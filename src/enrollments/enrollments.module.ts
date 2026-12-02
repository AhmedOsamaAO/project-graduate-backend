import { Module } from '@nestjs/common';
import { ChangeHistoryModule } from '../change-history/change-history.module';
import { StudentsModule } from '../students/students.module';
import { SupervisorsModule } from '../supervisors/supervisors.module';
import { EnrollmentAcademicSupervisorCorrectionGuard } from './enrollment-academic-supervisor-correction-guard';
import { EnrollmentQualificationMutationGuard } from './enrollment-qualification-mutation-guard';
import {
  EnrollmentsController,
  StudentEnrollmentsController,
} from './enrollments.controller';
import { ENROLLMENTS_CLOCK, EnrollmentsService } from './enrollments.service';
import { ThesesService } from './theses.service';
import { ThesisSupervisorCorrectionGuard } from './thesis-supervisor-correction-guard';
import {
  EnrollmentThesesController,
  ThesesController,
} from './theses.controller';

@Module({
  imports: [ChangeHistoryModule, StudentsModule, SupervisorsModule],
  controllers: [
    StudentEnrollmentsController,
    EnrollmentsController,
    EnrollmentThesesController,
    ThesesController,
  ],
  providers: [
    { provide: ENROLLMENTS_CLOCK, useValue: { now: () => new Date() } },
    EnrollmentQualificationMutationGuard,
    EnrollmentAcademicSupervisorCorrectionGuard,
    EnrollmentsService,
    ThesesService,
    ThesisSupervisorCorrectionGuard,
  ],
  exports: [EnrollmentsService, ThesesService],
})
export class EnrollmentsModule {}
