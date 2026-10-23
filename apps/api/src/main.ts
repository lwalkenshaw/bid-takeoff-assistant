import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadConfig } from './config';

async function bootstrap() {
  const config = loadConfig();
  // rawBody is needed to verify webhook signatures over the exact bytes received.
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.enableCors({ origin: config.webOrigin });
  await app.listen(config.port);
  Logger.log(
    `API on http://localhost:${config.port} (LLM_MODE=${config.llmMode}, model=${config.anthropicModel})`,
    'Bootstrap',
  );
}

void bootstrap();
