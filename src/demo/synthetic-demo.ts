import { randomBytes, randomInt } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import { DocumentsService } from '../documents/documents.service';
import {
  createBufferUploadSource,
  createSupervisorBufferUploadSource,
} from '../documents/multipart-upload';
import type { FileExecutionResult } from '../documents/file-operation-executor';
import { EnrollmentsService } from '../enrollments/enrollments.service';
import { ThesesService } from '../enrollments/theses.service';
import { PrismaService } from '../prisma/prisma.service';
import { FIXED_OFFICE } from '../reference-data/fixed-office';
import { ReferenceDataService } from '../reference-data/reference-data.service';
import { StaffAccounts } from '../staff-access/staff-accounts';
import { QualificationsService } from '../students/qualifications.service';
import { StudentsService } from '../students/students.service';
import { SupervisorsService } from '../supervisors/supervisors.service';
import { buildValidPdf, buildValidPng } from './synthetic-document-fixtures';

export async function populateSyntheticDemo(app: INestApplicationContext) {
  const staffAccounts = new StaffAccounts(app.get(PrismaService));
  const catalog = app.get(ReferenceDataService);
  const students = app.get(StudentsService);
  const qualifications = app.get(QualificationsService);
  const documents = app.get(DocumentsService);
  const enrollments = app.get(EnrollmentsService);
  const supervisors = app.get(SupervisorsService);
  const theses = app.get(ThesesService);

  const suffix = String(randomInt(1_000_000_000)).padStart(9, '0');
  const label = `DEMO ${suffix}`;
  const staff = await staffAccounts.provision(
    { attribution: 'Synthetic demo generator' },
    {
      username: `demo-writer-${suffix}`,
      fullName: `${label} Data Generator`,
      password: randomBytes(32).toString('hex'),
    },
  );
  const actor = { staffUserId: staff.id };
  const institution = await catalog.createInstitution(actor, {
    name: `${label} Example Technical University`,
    institutionType: 'PUBLIC_UNIVERSITY',
  });
  const awardingFaculty = await catalog.createFaculty(actor, {
    institutionId: institution.id,
    name: `${label} School of Engineering`,
  });
  const awardingDepartment = await catalog.createDepartment(actor, {
    facultyId: awardingFaculty.id,
    name: `${label} Software Engineering`,
  });
  const officeDepartment = await catalog.createDepartment(actor, {
    facultyId: FIXED_OFFICE.faculty.id,
    name: `${label} Computing`,
  });
  const internal = await supervisors.createSupervisor(actor, {
    fullName: `${label} Dr. Nadia Sample`,
    academicRank: 'PROFESSOR',
    affiliation: 'INTERNAL',
    departmentId: officeDepartment.id,
  });
  const external = await supervisors.createSupervisor(actor, {
    fullName: `${label} Dr. Karim Example`,
    academicRank: 'ASSOCIATE_PROFESSOR',
    affiliation: 'EXTERNAL',
    workplace: institution.name,
  });
  const evidence = published(
    await documents.uploadSupervisorDocument(
      actor,
      external.id,
      'external-evidence',
      createSupervisorBufferUploadSource({
        description: 'Synthetic appointment evidence for demonstration only',
        originalFileName: 'demo-supervisor-evidence.pdf',
        content: buildValidPdf(
          'DEMO ONLY - Example supervisor appointment evidence',
        ),
      }),
    ),
  );
  await supervisors.updateExternalApproval(actor, external.id, {
    expectedVersion: external.version,
    status: 'APPROVED',
  });

  const academic = await students.createStudent(actor, {
    fullName: `${label} Mariam Example`,
    nationalId: `0000${suffix}1`,
    birthDate: '1998-03-12',
    address: 'Demo district, Example City',
  });
  const bachelor = await qualifications.createQualification(
    actor,
    academic.id,
    {
      degreeLevel: 'BACHELOR',
      qualificationName: 'Example Bachelor of Software Engineering',
      departmentId: awardingDepartment.id,
      graduationYear: 2020,
      overallGrade: 'Very Good',
      equivalencyStatus: 'APPROVED',
      equivalencyDecisionNumber: `DEMO-EQ-${suffix}`,
      equivalencyDecisionDate: '2021-07-15',
    },
  );
  const transcript = published(
    await documents.uploadStudentDocument(
      actor,
      academic.id,
      'student-transcript',
      createBufferUploadSource({
        documentType: 'TRANSCRIPT',
        qualificationId: bachelor.id,
        originalFileName: 'demo-transcript.pdf',
        content: buildValidPdf(
          'DEMO ONLY - Example software engineering transcript',
        ),
      }),
    ),
  );
  const photo = published(
    await documents.uploadStudentDocument(
      actor,
      academic.id,
      'student-photo',
      createBufferUploadSource({
        documentType: 'PERSONAL_PHOTO',
        originalFileName: 'demo-placeholder.png',
        content: buildValidPng(),
      }),
    ),
  );
  await students.setSelectedPhoto(actor, academic.id, {
    expectedVersion: academic.version,
    documentId: photo.id,
  });
  const master = await enrollments.createEnrollment(actor, academic.id, {
    enrollmentType: 'MASTER',
    departmentId: officeDepartment.id,
    qualifyingQualificationId: bachelor.id,
    officialNumber: `DEMO-M-${suffix}`,
    enrollmentDate: '2022-09-01',
  });
  const thesis = await theses.register(actor, master.id, {
    titleAr: 'مثال تجريبي: جدولة المختبرات التعليمية',
    titleEn: 'Demo thesis: Scheduling teaching laboratories',
    registrationDate: '2023-03-01',
    team: [
      { supervisorId: internal.id, role: 'MAIN' },
      { supervisorId: external.id, role: 'CO_SUPERVISOR' },
    ],
  });

  const professional = await students.createStudent(actor, {
    fullName: `${label} Omar Sample`,
    nationalId: `0000${suffix}2`,
    birthDate: '1999-08-23',
  });
  const professionalPrerequisite = await qualifications.createQualification(
    actor,
    professional.id,
    {
      degreeLevel: 'BACHELOR',
      departmentId: officeDepartment.id,
      graduationYear: 2021,
      equivalencyStatus: 'NOT_REQUIRED',
    },
  );
  const registration = await enrollments.createEnrollment(
    actor,
    professional.id,
    {
      enrollmentType: 'PROFESSIONAL',
      departmentId: officeDepartment.id,
      qualifyingQualificationId: professionalPrerequisite.id,
      officialNumber: `DEMO-P-${suffix}`,
      enrollmentDate: '2023-09-01',
    },
  );
  await enrollments.changeAcademicSupervisor(actor, registration.id, {
    expectedVersion: registration.version,
    supervisorId: internal.id,
  });

  return {
    studentIds: [academic.id, professional.id],
    enrollmentIds: [master.id, registration.id],
    supervisorIds: [internal.id, external.id],
    documentIds: [transcript.id, photo.id, evidence.id],
    thesisId: thesis.id,
  };
}

function published(result: FileExecutionResult) {
  if (result.kind === 'PENDING') throw new Error('Demo upload is pending');
  return result.document;
}
