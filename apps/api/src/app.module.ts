import { Controller, Get, Logger, Module } from '@nestjs/common';
import { Pool } from 'pg';
import { ANSWER_PROVIDER, createAnswerProvider } from './answer/providers';
import { EMBEDDER, createEmbedder, type Embedder } from './embeddings/embedder';
import { HYBRID_SEARCH, HybridSearch } from './search/hybrid-search';
import { InMemoryVectorStore, PgVectorStore, VECTOR_STORE, type VectorStore } from './search/vector-store';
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
    { provide: EMBEDDER, inject: [CONFIG], useFactory: (config: AppConfig) => createEmbedder(config) },
    {
      provide: VECTOR_STORE,
      inject: [CONFIG],
      useFactory: async (config: AppConfig): Promise<VectorStore> => {
        if (!config.databaseUrl || config.embeddingsMode === 'off') return new InMemoryVectorStore();
        const store = new PgVectorStore(new Pool({ connectionString: config.databaseUrl }), config.embeddingsDimensions);
        await store.init();
        return store;
      },
    },
    {
      provide: HYBRID_SEARCH,
      inject: [CONFIG, EMBEDDER, VECTOR_STORE],
      useFactory: (config: AppConfig, embedder: Embedder | null, store: VectorStore) => {
        const log = new Logger('Search');
        log.log(
          embedder
            ? `Hybrid search: ${embedder.name} ${embedder.model} (${embedder.dimensions}d), vectors in ${store.name}`
            : 'Keyword search only (EMBEDDINGS_MODE=off)',
        );
        return new HybridSearch(embedder, store, { minSimilarity: config.vectorMinSimilarity, log: (m) => log.warn(m) });
      },
    },
    { provide: ANSWER_PROVIDER, inject: [CONFIG], useFactory: (config: AppConfig) => createAnswerProvider(config) },
    DocumentsService,
  ],
})
export class AppModule {}
