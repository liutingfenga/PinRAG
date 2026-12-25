import type { Answer, Source } from './index.js';
import type { AnswerV2, AnyLocation, CitationV2 } from './v2.js';

type V1Location = Source['location'];

/**
 * Downgrade a v2/mixed location strictly to one of the 4 v1 location kinds.
 * NEVER fabricates page/row/paragraph/line when absent; returns null if incompatible.
 */
export function downgradeLocationToV1(loc: AnyLocation): V1Location | null {
  if ('schemaVersion' in loc && loc.schemaVersion === 2) {
    if (loc.kind === 'xlsx' && typeof loc.sheet === 'string' && typeof loc.row === 'number') {
      return { kind: 'xlsx', sheet: loc.sheet, row: loc.row };
    }
    if (loc.kind === 'pdf' && typeof loc.page === 'number') {
      return { kind: 'pdf', page: loc.page };
    }
    if (loc.kind === 'docx' && typeof loc.paragraph === 'number') {
      return { kind: 'docx', paragraph: loc.paragraph };
    }
    if (loc.kind === 'text' && typeof loc.line === 'number') {
      return { kind: 'text', line: loc.line };
    }
    // Extended kinds (image without page, web, feishu_doc, feishu_sheet) cannot fabricate v1 anchors
    return null;
  }
  return loc as V1Location;
}

/**
 * Strict v2 -> v1 citation downgrade (§3.1.4):
 * - Rejects unreviewed vlm_description, graph_relation, synthesized_text, and rejected items.
 * - Rejects locations without a genuine v1 anchor.
 */
export function downgradeCitationToV1(citation: CitationV2): Source | null {
  if (citation.reviewStatus === 'rejected') return null;
  if (citation.evidenceOrigin === 'vlm_description' && citation.reviewStatus !== 'approved') {
    return null;
  }
  if (
    citation.evidenceOrigin === 'graph_relation' ||
    citation.evidenceOrigin === 'synthesized_text'
  ) {
    return null;
  }
  const v1Loc = downgradeLocationToV1(citation.location);
  if (!v1Loc) return null;
  return {
    id: citation.id,
    key: citation.key ?? citation.documentId,
    versionId: citation.versionId,
    text: citation.text,
    location: v1Loc,
  };
}

/**
 * Strict v2 -> v1 answer downgrade mapping (§3.1.4):
 * - Never exposes unreviewed OCR, unreviewed VLM descriptions, graph relations,
 *   or synthesized_text as v1 green / SUPPORTED.
 * - Non-green answers always force answer = null.
 */
export function downgradeResultToV1(result: AnswerV2): Answer & { requestId: string } {
  if (result.outputKind === 'general_generation') {
    return {
      requestId: result.requestId,
      status: 'yellow',
      reason: 'UNVERIFIED',
      answer: null,
      citations: [],
      generationCalled: result.generationCalled,
    };
  }

  const hasDisallowedGreenOrigin = result.citations.some((c) => {
    if (c.reviewStatus === 'rejected') return true;
    if (c.evidenceOrigin === 'synthesized_text' || c.evidenceOrigin === 'graph_relation') {
      return true;
    }
    if (
      (c.evidenceOrigin === 'ocr_text' || c.evidenceOrigin === 'vlm_description') &&
      c.reviewStatus !== 'approved'
    ) {
      return true;
    }
    return downgradeLocationToV1(c.location) === null;
  });

  const compatibleCitations = result.citations
    .map(downgradeCitationToV1)
    .filter((c): c is Source => c !== null);

  if (result.status === 'red') {
    return {
      requestId: result.requestId,
      status: 'red',
      reason: 'NO_EVIDENCE',
      answer: null,
      citations: [],
      generationCalled: false,
    };
  }

  if (result.status === 'green' && !hasDisallowedGreenOrigin) {
    if (
      compatibleCitations.length === 1 &&
      result.answer !== null &&
      result.answer === compatibleCitations[0].text
    ) {
      return {
        requestId: result.requestId,
        status: 'green',
        reason: 'SUPPORTED',
        answer: result.answer,
        citations: compatibleCitations,
        generationCalled: result.generationCalled,
      };
    }
  }

  // Downgrade any unsafe green or unverified/extended-origin result to yellow with answer: null
  if (compatibleCitations.length === 0 && result.citations.length > 0 && hasDisallowedGreenOrigin) {
    return {
      requestId: result.requestId,
      status: 'yellow',
      reason: 'UNVERIFIED',
      answer: null,
      citations: [],
      generationCalled: result.generationCalled,
    };
  }

  return {
    requestId: result.requestId,
    status: 'yellow',
    reason:
      result.status === 'green'
        ? 'UNVERIFIED'
        : result.reason === 'SUPPORTED'
          ? 'UNVERIFIED'
          : result.reason,
    answer: null,
    citations: compatibleCitations,
    generationCalled: result.generationCalled,
  };
}
