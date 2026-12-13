import 'reflect-metadata';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  UnauthorizedException,
  UploadedFile,
  UseInterceptors,
  UseGuards,
  type ExecutionContext,
  HttpCode,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { extname } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { formats } from '@pinrag/doc-parser';
import { question, upload } from '@pinrag/shared';
import { Store } from './store.js';

const token = process.env.API_TOKEN;
if (!token || token.length < 32 || !process.env.DATABASE_URL)
  throw Error('Set API_TOKEN (>=32 characters) and DATABASE_URL');
class Auth {
  canActivate(context: ExecutionContext) {
    const expected = Buffer.from('Bearer ' + token);
    const value = Buffer.from(context.switchToHttp().getRequest().headers.authorization ?? '');
    if (value.length !== expected.length || !timingSafeEqual(expected, value))
      throw new UnauthorizedException();
    return true;
  }
}
@Controller()
class Health {
  constructor(private readonly store: Store) {}
  @Get('health') check() {
    return this.store.health();
  }
}
@Controller('v1')
@UseGuards(Auth)
class Api {
  constructor(private readonly store: Store) {}
  @Post('documents')
  @HttpCode(202)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 2, fieldSize: 128 },
    }),
  )
  add(
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
    @Body() body: unknown,
  ) {
    const params = upload.safeParse(body);
    const format = extname(file?.originalname ?? '')
      .slice(1)
      .toLowerCase();
    if (!params.success || !file?.buffer.length || !formats.includes(format))
      throw new BadRequestException('Expected key, file and optional headerRows');
    return this.store.enqueue(params.data.key, format, params.data.headerRows, file.buffer);
  }
  @Get('documents') list() {
    return this.store.list();
  }
  @Get('documents/:id') version(@Param('id', ParseUUIDPipe) id: string) {
    return this.store.version(id);
  }
  @Get('citations/:id') cite(@Param('id', ParseUUIDPipe) id: string) {
    return this.store.citation(id);
  }
  @Post('questions')
  @HttpCode(200)
  ask(@Body() body: unknown) {
    const input = question.safeParse(body);
    if (!input.success) throw new BadRequestException('Expected question (1–500 characters)');
    return this.store.ask(input.data.question);
  }
}
@Module({ controllers: [Health, Api], providers: [Store] })
class App {}
const app = await NestFactory.create(App);
app.enableShutdownHooks();
await app.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
