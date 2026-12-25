export interface EmbeddingDisplayInfo {
  mode: 'local_hash' | 'remote' | 'unconfigured' | 'disconnected' | 'unknown';
  shortLabel: string;
  label: string;
  detail: string;
  isRemote: boolean;
}

/**
 * F02 fix: Unified embedding mode resolver for both v1 `/health` (`hash` | `remote`)
 * and v2 `/v2/system/status`. Unknown values are NEVER mislabeled as Cloud!
 */
export function resolveEmbeddingDisplay(
  input:
    | {
        status?: string;
        embedding?: string | null | { mode?: string; provider?: string | null; model?: string | null; dimensions?: number | null; label?: string; shortLabel?: string; detail?: string; isRemote?: boolean };
        mode?: string | null;
        provider?: string | null;
        model?: string | null;
        dimensions?: number | null;
        configured?: boolean;
      }
    | null
    | undefined,
): EmbeddingDisplayInfo {
  if (!input) {
    return {
      mode: 'disconnected',
      shortLabel: '—',
      label: '服务待连接',
      detail: '尚未连接到后端健康检查端点',
      isRemote: false,
    };
  }
  const nested = typeof input.embedding === 'object' && input.embedding !== null ? input.embedding : null;
  const rawMode = nested?.mode ?? input.mode ?? (typeof input.embedding === 'string' ? input.embedding : null);
  const provider = nested?.provider ?? input.provider;
  const model = nested?.model ?? input.model;
  const dims = nested?.dimensions ?? input.dimensions;

  if (rawMode === 'hash' || rawMode === 'hash-256-v1' || rawMode === 'local_hash') {
    return {
      mode: 'local_hash',
      shortLabel: 'Local',
      label: '本地 Hash 向量',
      detail: dims ? `本地 256 维确定性哈希 (${dims} 维)` : '本地 256 维确定性哈希（离线可用）',
      isRemote: false,
    };
  }
  if (rawMode === 'remote') {
    const provLabel = provider || '远程供应商';
    const modelLabel = model ? ` · ${model}` : '';
    return {
      mode: 'remote',
      shortLabel: 'Remote',
      label: `${provLabel}${modelLabel}`,
      detail: dims ? `远程向量服务 (${dims} 维)` : '远程向量服务',
      isRemote: true,
    };
  }
  if (input.configured === false || rawMode === 'unconfigured' || rawMode === 'none') {
    return {
      mode: 'unconfigured',
      shortLabel: '未配置',
      label: '未配置向量服务',
      detail: '请在连接与设置中配置模型或启用本地 Hash 模式',
      isRemote: false,
    };
  }
  return {
    mode: 'unknown',
    shortLabel: '未知',
    label: `未知向量模式 (${String(rawMode ?? 'empty')})`,
    detail: '健康响应未匹配已知模式，不会默认标记为 Cloud',
    isRemote: false,
  };
}

export function formatLocationLabel(location: Record<string, unknown> | undefined | null): string {
  if (!location) return '';
  if (location.kind === 'pdf') return `第 ${location.page ?? '?'} 页`;
  if (location.kind === 'xlsx') {
    const header = Array.isArray(location.headerPath) && location.headerPath.length
      ? ` · ${location.headerPath[0]}`
      : '';
    return `${location.sheet ?? 'Sheet'} · 第 ${location.row ?? '?'} 行${header}`;
  }
  if (location.kind === 'docx') {
    const tbl = location.table as { tableIndex?: number; row?: number; col?: number } | undefined;
    const tblSuffix = tbl ? ` (表${(tbl.tableIndex ?? 0) + 1} R${tbl.row}C${tbl.col ?? 1})` : '';
    return `第 ${location.paragraph ?? '?'} 段${tblSuffix}`;
  }
  if (location.kind === 'image') return `图片区域${location.page ? ` · 第 ${location.page} 页` : ''}`;
  return `第 ${location.line ?? '?'} 行`;
}

export function originLabel(origin?: string | null): string {
  const map: Record<string, string> = {
    native_text: '原生文本',
    human_curated: '人工修订',
    ocr_text: 'OCR 识别',
    vlm_description: '视觉模型描述 · 待核对原图',
    graph_relation: '图谱关系',
    synthesized_text: '综合生成（未核验）',
  };
  return map[origin ?? 'native_text'] ?? origin ?? '未知来源';
}

export function reviewStatusLabel(status?: string | null): string {
  const map: Record<string, string> = {
    unreviewed: '待复核',
    approved: '已复核',
    rejected: '已驳回',
  };
  return map[status ?? 'approved'] ?? status ?? '未知';
}

export function jobErrorGuidance(code?: string | null): string {
  if (!code) return '';
  if (code.startsWith('NO_TEXT_PAGES:')) {
    return `检测到扫描页或无文本页（${code.slice(14)}），请开启 OCR 解析服务后重试。`;
  }
  const map: Record<string, string> = {
    MERGED_DATA: 'Excel 数据区存在合并单元格，请拆分后导入或确认表头行数（1—8 行）。',
    FORMULA_OR_ERROR_CELL: 'Excel 包含公式或错误单元格，请转为静态数值后重新导入。',
    MISSING_HEADER: '存在缺少表头标题的数据列，请检查表头行数设置。',
    CHUNK_COUNT: '切片数量超过单文档上限（2,000）或为空。',
    PAGE_LIMIT: 'PDF 页数超过上限（100 页）。',
    ARCHIVE_TOO_LARGE: '解压后 Office 文档体积超过安全限制。',
    PROVIDER_ERROR: '模型供应商请求失败，请检查模型配置与网络连通性。',
    PROFILE_CHANGED: '向量模型配置已变更，请重新提交或执行索引重建。',
    PIXEL_LIMIT: '图片像素超过安全上限，已阻止解压炸弹。',
    TASK_CANCELLED: '任务已按请求取消。',
  };
  return map[code] ?? code;
}

export function formatRatio(metric?: { numerator: number; denominator: number; ratio: number | null } | null): string {
  if (!metric || metric.denominator === 0 || metric.ratio === null) return '无样本 (0/0)';
  return `${(metric.ratio * 100).toFixed(1)}% (${metric.numerator}/${metric.denominator})`;
}

export function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.valueOf())) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}
