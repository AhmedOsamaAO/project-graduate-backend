import { randomBytes, randomInt } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request, { type Response, type Test } from 'supertest';
import type { App } from 'supertest/types';
import { createApplication } from '../src/bootstrap';
import { ERROR_CODES } from '../src/common/errors/error-codes';
import { loadAppConfig } from '../src/config/app-config';
import { PrivateFileStorage } from '../src/documents/private-file-storage';
import { withPostgresSession } from '../src/prisma/postgres-session';
import { FIXED_OFFICE } from '../src/reference-data/fixed-office';
import { provisionAndLogin } from './support/auth-helper';
import {
  buildValidPdf,
  buildValidPng,
  captureBinaryBody,
} from './support/document-fixtures';
import { createTestEnvironment } from './support/test-environment';

const api = '/api/v1';

function resource({ body }: Response): { id: number; version: number } {
  return (body as { data: { id: number; version: number } }).data;
}

function expectError(
  test: Test,
  status: number,
  code: string,
): Promise<Response> {
  return test.expect(status).expect(({ body }: Response) => {
    expect(body).toMatchObject({ code });
  });
}

async function restoredConfiguration() {
  const databaseUrl = process.env.REHEARSAL_DATABASE_URL ?? '';
  const storage = process.env.REHEARSAL_STORAGE_ROOT ?? '';
  const invalidTarget = new Error(
    'Restored verification requires the isolated database, login and storage described in docs/operations-runbook.md',
  );
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw invalidTarget;
  }
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    !url.port ||
    url.pathname !== '/graduate_rehearsal' ||
    url.username !== 'graduate_rehearsal_app' ||
    url.search ||
    url.hash ||
    !isAbsolute(storage) ||
    basename(await realpath(storage)) !== 'graduate-rehearsal-storage'
  ) {
    throw invalidTarget;
  }
  const marked = await withPostgresSession(databaseUrl, async (client) => {
    const { rows } = await client.query<{ marked: boolean }>(`
      SELECT (shobj_description(oid, 'pg_database') = 'graduate-rehearsal-only')
        AS marked
      FROM pg_database WHERE datname = current_database()
    `);
    return rows[0]?.marked;
  });
  if (!marked) {
    throw new Error(
      'The restored database must be marked graduate-rehearsal-only',
    );
  }
  const config = loadAppConfig({
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    PRIVATE_STORAGE_ROOT: storage,
    FRONTEND_ORIGINS: 'http://localhost:5173',
  });
  await new PrivateFileStorage(config).assertReadableDirectories();
  return config;
}

it('completes the postgraduate record path and reads the persisted record after restart', async () => {
  const restored = process.env.GRADUATE_REHEARSAL === '1';
  const environment = restored ? undefined : await createTestEnvironment();
  let app: INestApplication<App> | undefined;
  try {
    const config = restored ? await restoredConfiguration() : loadAppConfig();
    app = (await createApplication({ config })) as INestApplication<App>;
    let server = request(app.getHttpServer());
    const run = String(randomInt(0, 1_000_000_000_000)).padStart(12, '0');
    const name = `Synthetic Release Verification ${run}`;
    const staff = await provisionAndLogin(app, {
      username: `verify.${run}`,
      fullName: `${name} Staff`,
      password: randomBytes(24).toString('hex'),
    });
    const auth = {
      Cookie: staff.sessionCookie,
      Origin: staff.origin,
      'X-CSRF-Token': staff.csrfToken,
    };
    const post = (path: string, body: Record<string, unknown>) =>
      server.post(`${api}${path}`).set(auth).send(body);
    const put = (path: string, body: Record<string, unknown>) =>
      server.put(`${api}${path}`).set(auth).send(body);
    const get = (path: string) =>
      server.get(`${api}${path}`).set('Cookie', staff.sessionCookie);

    await server.get(`${api}/students`).expect(401);
    const institution = resource(
      await post('/institutions', {
        name: `${name} University`,
        institutionType: 'PUBLIC_UNIVERSITY',
      }).expect(201),
    );
    const awardingFaculty = resource(
      await post('/faculties', {
        institutionId: institution.id,
        name: `${name} Faculty`,
      }).expect(201),
    );
    const awardingDepartment = resource(
      await post('/departments', {
        facultyId: awardingFaculty.id,
        name: `${name} Awarding Department`,
      }).expect(201),
    );
    const departmentInput = {
      facultyId: FIXED_OFFICE.faculty.id,
      name: `${name} Operating Department`,
    };
    const department = resource(
      await post('/departments', departmentInput).expect(201),
    );
    await expectError(
      post('/departments', departmentInput),
      409,
      ERROR_CODES.DEPARTMENT_NAME_EXISTS,
    );
    await expectError(
      post('/departments', { ...departmentInput, facultyId: 2147483647 }),
      404,
      ERROR_CODES.NOT_FOUND,
    );

    const studentInput = {
      fullName: `${name} Student`,
      nationalId: `00${run}`,
    };
    const student = resource(await post('/students', studentInput).expect(201));
    await expectError(
      post('/students', studentInput),
      409,
      ERROR_CODES.STUDENT_NATIONAL_ID_EXISTS,
    );
    const secondStudent = resource(
      await post('/students', {
        fullName: `${name} Professional Student`,
        nationalId: `01${run}`,
      }).expect(201),
    );
    const qualificationInput = {
      departmentId: awardingDepartment.id,
      degreeLevel: 'BACHELOR',
      equivalencyStatus: 'NOT_REQUIRED',
    };
    const qualify = async (studentId: number) =>
      resource(
        await post(`/students/${studentId}/qualifications`, qualificationInput)
          .expect(201)
          .expect(({ body }: Response) => {
            expect(body).toMatchObject({
              data: {
                studentId,
                institutionId: institution.id,
                facultyId: awardingFaculty.id,
                departmentId: awardingDepartment.id,
              },
            });
          }),
      );
    const qualification = await qualify(student.id);
    const otherQualification = await qualify(secondStudent.id);
    const pdf = buildValidPdf(name);
    const upload = (qualificationId: number, key: string) =>
      server
        .post(`${api}/students/${student.id}/documents`)
        .set(auth)
        .set('Idempotency-Key', key)
        .field('documentType', 'TRANSCRIPT')
        .field('qualificationId', String(qualificationId))
        .attach('file', pdf, {
          filename: 'rehearsal-transcript.pdf',
          contentType: 'application/pdf',
        });
    await expectError(
      upload(otherQualification.id, 'wrong-qualification'),
      409,
      ERROR_CODES.DOCUMENT_QUALIFICATION_STUDENT_MISMATCH,
    );
    const document = resource(
      await upload(qualification.id, 'record-path-transcript').expect(201),
    );
    const photo = resource(
      await server
        .post(`${api}/students/${student.id}/documents`)
        .set(auth)
        .set('Idempotency-Key', 'record-path-photo')
        .field('documentType', 'PERSONAL_PHOTO')
        .attach('file', buildValidPng(), {
          filename: 'rehearsal-photo.png',
          contentType: 'image/png',
        })
        .expect(201),
    );
    await expectError(
      put(`/students/${secondStudent.id}/selected-photo`, {
        documentId: photo.id,
        expectedVersion: secondStudent.version,
      }),
      409,
      ERROR_CODES.DOCUMENT_OWNER_MISMATCH,
    );
    await put(`/students/${student.id}/selected-photo`, {
      documentId: photo.id,
      expectedVersion: student.version,
    }).expect(200);
    const downloadPath = `/documents/${document.id}/download`;
    await server.get(`${api}${downloadPath}`).expect(401);
    const verifyDownload = async () => {
      const response = await get(downloadPath)
        .buffer(true)
        .parse(captureBinaryBody)
        .expect('Content-Type', 'application/pdf')
        .expect('X-Content-Type-Options', 'nosniff')
        .expect(200);
      expect(response.body).toEqual(pdf);
    };
    await verifyDownload();

    const enrollmentInput = {
      departmentId: department.id,
      qualifyingQualificationId: qualification.id,
      enrollmentType: 'MASTER',
      officialNumber: '00017',
      enrollmentDate: '2025-01-01',
    };
    const enrollments = `/students/${student.id}/enrollments`;
    await expectError(
      post(enrollments, {
        ...enrollmentInput,
        qualifyingQualificationId: otherQualification.id,
      }),
      409,
      ERROR_CODES.ENROLLMENT_QUALIFICATION_STUDENT_MISMATCH,
    );
    const master = resource(
      await post(enrollments, enrollmentInput).expect(201),
    );
    await expectError(
      post(enrollments, enrollmentInput),
      409,
      ERROR_CODES.STUDENT_ACTIVE_ENROLLMENT_EXISTS,
    );
    const professional = resource(
      await post(`/students/${secondStudent.id}/enrollments`, {
        ...enrollmentInput,
        enrollmentType: 'PROFESSIONAL',
        qualifyingQualificationId: otherQualification.id,
      }).expect(201),
    );
    const lead = resource(
      await post('/supervisors', {
        fullName: `${name} Professor`,
        affiliation: 'INTERNAL',
        academicRank: 'PROFESSOR',
        departmentId: department.id,
      }).expect(201),
    );
    const colleague = resource(
      await post('/supervisors', {
        fullName: `${name} Lecturer`,
        affiliation: 'INTERNAL',
        academicRank: 'LECTURER',
        departmentId: department.id,
      }).expect(201),
    );
    await put(`/enrollments/${professional.id}/academic-supervisor`, {
      supervisorId: lead.id,
      expectedVersion: professional.version,
    }).expect(200);
    const main = { supervisorId: lead.id, role: 'MAIN' };
    const thesisInput = {
      titleAr: 'أطروحة للتحقق من الإصدار',
      titleEn: `${name} Thesis`,
      registrationDate: '2025-02-01',
      team: [main],
    };
    const thesisPath = `/enrollments/${master.id}/theses`;
    const thesis = resource(await post(thesisPath, thesisInput).expect(201));
    await expectError(
      post(thesisPath, thesisInput),
      409,
      ERROR_CODES.THESIS_ALREADY_REGISTERED,
    );
    const team = [main, { supervisorId: colleague.id, role: 'CO_SUPERVISOR' }];
    await put(`/theses/${thesis.id}/team`, {
      expectedVersion: thesis.version,
      team,
    }).expect(200);

    await app.close();
    app = undefined;
    app = (await createApplication({ config })) as INestApplication<App>;
    server = request(app.getHttpServer());
    await get(`/enrollments/${master.id}`)
      .expect(200)
      .expect(({ body }: Response) => {
        expect(body).toMatchObject({
          data: {
            departmentId: department.id,
            qualifyingQualificationId: qualification.id,
            officialNumber: '00017',
          },
        });
      });
    await get(`/enrollments/${professional.id}`)
      .expect(200)
      .expect(({ body }: Response) => {
        expect(body).toMatchObject({
          data: {
            academicSupervisorId: lead.id,
            enrollmentType: 'PROFESSIONAL',
          },
        });
      });
    await get(`/theses/${thesis.id}`)
      .expect(200)
      .expect(({ body }: Response) => {
        const persisted = (
          body as { data: { enrollmentId: number; team: unknown[] } }
        ).data;
        expect(persisted.enrollmentId).toBe(master.id);
        expect(persisted.team).toHaveLength(team.length);
        for (const member of team) {
          expect(persisted.team).toContainEqual(member);
        }
      });
    await get(`/documents/${document.id}`)
      .expect(200)
      .expect(({ body }: Response) => {
        expect(body).toMatchObject({
          data: { studentId: student.id, qualificationId: qualification.id },
        });
      });
    await get(`/students/${student.id}`)
      .expect(200)
      .expect(({ body }: Response) => {
        expect(body).toMatchObject({
          data: { selectedPhotoDocumentId: photo.id, nationalId: `00${run}` },
        });
      });
    await verifyDownload();
  } finally {
    try {
      await app?.close();
    } finally {
      await environment?.close();
    }
  }
});
