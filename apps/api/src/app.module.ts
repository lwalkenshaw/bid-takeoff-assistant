import { Controller, Get, Module } from '@nestjs/common';
import { CONFIG, loadConfig, type AppConfig } from './config';
import { DocumentsController } from './documents/documents.controller';
import { DocumentsService } from './documents/documents.service';
import { EXTRACTION_PROVIDER, createProvider } from './extraction/providers';
import { DOCUMENT_STORE, DocumentStore } from './store/document-store';
import { SAGE_CLIENT, SageClient } from './sync/sage-client';
import { WebhooksController } from './webhooks/webhooks.controller';

@Controller('health')
class HealthController {
  @Get()
  health() {
    return { ok: true };
  }
}

@Module({
  controllers: [HealthController, DocumentsController, WebhooksController],
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig() },
    {
      provide: DOCUMENT_STORE,
      inject: [CONFIG],
      useFactory: async (config: AppConfig) => {
        const store = new DocumentStore(config.dataDir);
        await store.init();
        return store;
      },
    },
    { provide: EXTRACTION_PROVIDER, inject: [CONFIG], useFactory: (config: AppConfig) => createProvider(config) },
    {
      provide: SAGE_CLIENT,
      inject: [CONFIG],
      useFactory: (config: AppConfig) => new SageClient({ baseUrl: config.sageBaseUrl, apiKey: config.sageApiKey }),
    },
    DocumentsService,
  ],
})
export class AppModule {}
