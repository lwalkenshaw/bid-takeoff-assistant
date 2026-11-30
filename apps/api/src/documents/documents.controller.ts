import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { DocumentsService } from './documents.service';

@Controller('documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get()
  list() {
    return this.documents.list().map(({ pages, items, ...summary }) => ({
      ...summary,
      pageCount: pages.length,
      itemCount: items.length,
      flaggedCount: items.filter((i) => i.flags.some((f) => f.blocking)).length,
    }));
  }

  @Post()
  @UseInterceptors(FileInterceptor('file'))
  upload(@UploadedFile() file: Express.Multer.File | undefined) {
    if (!file) throw new BadRequestException('Send the PDF as multipart field "file"');
    return this.documents.upload(file.originalname, file.buffer);
  }

  /** Search every document. Declared before ':id' so "search" is not read as a document id. */
  @Get('search')
  searchAll(@Query('q') q: string | undefined, @Query('limit') limit?: string) {
    return this.documents.search(q, undefined, Number(limit) || 5);
  }

  /** Answer a question across every document. Declared before ':id' for the same reason as search. */
  @Post('ask')
  @HttpCode(200)
  askAll(@Body() body: { question?: string }) {
    return this.documents.ask(body?.question);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.documents.get(id);
  }

  @Get(':id/search')
  search(@Param('id') id: string, @Query('q') q: string | undefined, @Query('limit') limit?: string) {
    return this.documents.search(q, id, Number(limit) || 5);
  }

  @Post(':id/ask')
  @HttpCode(200)
  ask(@Param('id') id: string, @Body() body: { question?: string }) {
    return this.documents.ask(body?.question, id);
  }

  @Get(':id/pdf')
  pdf(@Param('id') id: string, @Res() res: Response) {
    res.type('application/pdf').sendFile(this.documents.pdfPath(id));
  }

  @Get(':id/pages/:page/image')
  async pageImage(@Param('id') id: string, @Param('page') page: string, @Res() res: Response) {
    res.type('image/png').sendFile(await this.documents.pageImage(id, Number(page)));
  }

  @Get(':id/payload')
  payload(@Param('id') id: string) {
    return this.documents.buildPayload(this.documents.get(id));
  }

  @Post(':id/extract')
  @HttpCode(202)
  reextract(@Param('id') id: string) {
    return this.documents.reextract(id);
  }

  @Patch(':id/items/:itemId')
  updateItem(@Param('id') id: string, @Param('itemId') itemId: string, @Body() body: unknown) {
    return this.documents.updateItem(id, itemId, body);
  }

  @Post(':id/items/:itemId/approve')
  @HttpCode(200)
  approveItem(@Param('id') id: string, @Param('itemId') itemId: string, @Body() body: { note?: string }) {
    return this.documents.approveItem(id, itemId, body?.note);
  }

  @Post(':id/items/:itemId/reject')
  @HttpCode(200)
  rejectItem(@Param('id') id: string, @Param('itemId') itemId: string, @Body() body: { note?: string }) {
    return this.documents.rejectItem(id, itemId, body?.note);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(@Param('id') id: string) {
    return this.documents.approveTakeoff(id);
  }

  @Post(':id/sync')
  @HttpCode(202)
  sync(@Param('id') id: string) {
    return this.documents.sync(id);
  }
}
