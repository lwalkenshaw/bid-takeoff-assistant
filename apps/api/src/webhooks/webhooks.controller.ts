import {
  BadRequestException,
  Controller,
  HttpCode,
  Inject,
  Logger,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import { WEBHOOK_SIGNATURE_HEADER, WebhookEventSchema } from '@bta/shared';
import { CONFIG, type AppConfig } from '../config';
import { DocumentsService } from '../documents/documents.service';
import { verifyWebhook } from '../sync/webhook-signature';

@Controller('webhooks')
export class WebhooksController {
  private readonly log = new Logger(WebhooksController.name);

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly documents: DocumentsService,
  ) {}

  /**
   * Order matters: verify the signature on the raw bytes first, then parse, then dedupe.
   * Always answer 2xx for duplicates so the sender stops retrying.
   */
  @Post('sage')
  @HttpCode(200)
  async sage(@Req() req: RawBodyRequest<Request>) {
    const raw = req.rawBody?.toString('utf8') ?? '';
    const check = verifyWebhook(this.config.sageWebhookSecret, req.header(WEBHOOK_SIGNATURE_HEADER), raw);
    if (!check.ok) {
      this.log.warn(`Rejected webhook: ${check.reason}`);
      throw new UnauthorizedException(check.reason);
    }
    const parsed = WebhookEventSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) throw new BadRequestException('Unrecognised event shape');
    const result = await this.documents.applyWebhook(parsed.data);
    this.log.log(`Webhook ${parsed.data.id} (${parsed.data.type}): ${result}`);
    return { received: true, result };
  }
}
