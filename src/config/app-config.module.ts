import { DynamicModule, Global, Module } from '@nestjs/common';
import type { AppConfig } from './app-config';

export const APP_CONFIG = Symbol('APP_CONFIG');
export const APP_BACKGROUND_JOBS = Symbol('APP_BACKGROUND_JOBS');

@Global()
@Module({})
export class AppConfigModule {
  static register(config: AppConfig, backgroundJobs = true): DynamicModule {
    return {
      module: AppConfigModule,
      global: true,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: APP_BACKGROUND_JOBS, useValue: backgroundJobs },
      ],
      exports: [APP_CONFIG, APP_BACKGROUND_JOBS],
    };
  }
}
