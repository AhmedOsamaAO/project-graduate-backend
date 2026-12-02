import { DynamicModule, Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ChangeHistoryModule } from './change-history/change-history.module';
import { AppConfigModule } from './config/app-config.module';
import type { AppConfig } from './config/app-config';
import { DocumentsModule } from './documents/documents.module';
import { EnrollmentsModule } from './enrollments/enrollments.module';
import { PrismaModule } from './prisma/prisma.module';
import { ReferenceDataModule } from './reference-data/reference-data.module';
import { StaffAccessModule } from './staff-access/staff-access.module';
import { StudentsModule } from './students/students.module';
import { SupervisorsModule } from './supervisors/supervisors.module';

@Module({})
export class AppModule {
  static register(
    config: AppConfig,
    { backgroundJobs = true }: { readonly backgroundJobs?: boolean } = {},
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [
        AppConfigModule.register(config, backgroundJobs),
        PrismaModule,
        ChangeHistoryModule,
        StaffAccessModule,
        ReferenceDataModule,
        StudentsModule,
        DocumentsModule,
        SupervisorsModule,
        EnrollmentsModule,
      ],
      controllers: [AppController],
      providers: [AppService],
    };
  }
}
