import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createApplication } from '../src/bootstrap';
import {
  formatCalendarDate,
  getOfficeToday,
  parseCalendarDate,
} from '../src/common/dates/office-calendar';
import { ERROR_CODES } from '../src/common/errors/error-codes';
import type { ThesisView } from '../src/enrollments/theses.views';
import {
  AcademicRank,
  DegreeLevel,
  EnrollmentStatus,
  EnrollmentType,
  EquivalencyStatus,
  InstitutionType,
  SupervisorAffiliation,
} from '../src/generated/prisma/client';
import { FIXED_OFFICE } from '../src/reference-data/fixed-office';
import { provisionAndLogin, type SignedInStaff } from './support/auth-helper';
import {
  createTestEnvironment,
  type TestEnvironment,
} from './support/test-environment';

interface OpenApiOperation {
  responses?: Record<string, unknown>;
  security?: Record<string, string[]>[];
}

interface OpenApiDocument {
  paths: Record<string, Record<string, OpenApiOperation>>;
  components: {
    schemas: Record<string, { properties?: Record<string, unknown> }>;
    securitySchemes?: Record<string, unknown>;
  };
}

interface StudentPayload {
  id: number;
  version: number;
  archivedAt: string | null;
}

interface CatalogPayload {
  id: number;
  version: number;
}

interface SupervisorPayload {
  id: number;
  affiliation: SupervisorAffiliation;
  version: number;
}

interface QualificationPayload {
  id: number;
  studentId: number;
  degreeLevel: DegreeLevel;
  equivalencyStatus: EquivalencyStatus;
  archivedAt: string | null;
  version: number;
}

interface EnrollmentPayload {
  id: number;
  studentId: number;
  enrollmentType: EnrollmentType;
  departmentId: number;
  qualifyingQualificationId: number;
  officialNumber: string;
  enrollmentDate: string;
  status: EnrollmentStatus;
  completionDate: string | null;
  cancellationDate: string | null;
  cancellationReason: string | null;
  academicSupervisorId: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

interface HistoryPayload {
  id: number;
  recordType: string;
  recordId: number | null;
  action: string;
  actorKind: string;
  staffUser: { id: number; username: string; fullName: string } | null;
  occurredAt: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

function nextOfficeDate(): string {
  const todayUtc = parseCalendarDate(getOfficeToday())!;
  todayUtc.setUTCDate(todayUtc.getUTCDate() + 1);
  return formatCalendarDate(todayUtc);
}

describe('enrollments and qualifying qualification protection HTTP API (e2e)', () => {
  let app: INestApplication<App>;
  let environment: TestEnvironment;
  let staffOne: SignedInStaff;
  let staffTwo: SignedInStaff;
  let operatingDeptA: CatalogPayload;
  let operatingDeptB: CatalogPayload;
  let externalDept: CatalogPayload;

  beforeAll(async () => {
    environment = await createTestEnvironment();
    app = (await createApplication()) as INestApplication<App>;
    staffOne = await provisionAndLogin(app, {
      username: 'enroll.staff.one',
      fullName: 'Enrollments Staff One',
    });
    staffTwo = await provisionAndLogin(app, {
      username: 'enroll.staff.two',
      fullName: 'Enrollments Staff Two',
    });

    operatingDeptA = await postJson<CatalogPayload>(
      '/api/v1/departments',
      { facultyId: FIXED_OFFICE.faculty.id, name: 'CS E2E Dept' },
      201,
    );
    operatingDeptB = await postJson<CatalogPayload>(
      '/api/v1/departments',
      { facultyId: FIXED_OFFICE.faculty.id, name: 'IS E2E Dept' },
      201,
    );
    const extInst = await postJson<CatalogPayload>(
      '/api/v1/institutions',
      {
        name: 'External E2E University',
        institutionType: InstitutionType.PUBLIC_UNIVERSITY,
      },
      201,
    );
    const extFac = await postJson<CatalogPayload>(
      '/api/v1/faculties',
      { institutionId: extInst.id, name: 'External E2E Engineering' },
      201,
    );
    externalDept = await postJson<CatalogPayload>(
      '/api/v1/departments',
      { facultyId: extFac.id, name: 'External E2E Dept' },
      201,
    );
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (environment) {
      await environment.close();
    }
  });

  async function postJson<T>(
    path: string,
    payload: Record<string, unknown>,
    expectedStatus: number,
    staff = staffOne,
  ): Promise<T> {
    const response = await request(app.getHttpServer())
      .post(path)
      .set('Origin', staff.origin)
      .set('Cookie', staff.sessionCookie)
      .set('X-CSRF-Token', staff.csrfToken)
      .send(payload)
      .expect(expectedStatus);
    return (response.body as { data: T }).data;
  }

  async function patchJson<T>(
    path: string,
    payload: Record<string, unknown>,
    expectedStatus = 200,
    staff = staffOne,
  ): Promise<T> {
    const response = await request(app.getHttpServer())
      .patch(path)
      .set('Origin', staff.origin)
      .set('Cookie', staff.sessionCookie)
      .set('X-CSRF-Token', staff.csrfToken)
      .send(payload)
      .expect(expectedStatus);
    return (response.body as { data: T }).data;
  }

  async function putJson<T>(
    path: string,
    payload: Record<string, unknown>,
    expectedStatus = 200,
    staff = staffOne,
  ): Promise<T> {
    const response = await request(app.getHttpServer())
      .put(path)
      .set('Origin', staff.origin)
      .set('Cookie', staff.sessionCookie)
      .set('X-CSRF-Token', staff.csrfToken)
      .send(payload)
      .expect(expectedStatus);
    return (response.body as { data: T }).data;
  }

  function createStudent(fullName: string, nationalId: string) {
    return postJson<StudentPayload>(
      '/api/v1/students',
      { fullName, nationalId },
      201,
    );
  }

  function createQualification(
    studentId: number,
    payload: Record<string, unknown>,
  ) {
    return postJson<QualificationPayload>(
      `/api/v1/students/${studentId}/qualifications`,
      payload,
      201,
    );
  }

  it('registers, corrects, replaces the team and withdraws a thesis without losing its references', async () => {
    const student = await createStudent('Thesis Workflow', '29901011234991');
    const qualification = await createQualification(student.id, {
      degreeLevel: 'BACHELOR',
      equivalencyStatus: 'NOT_REQUIRED',
    });
    const enrollment = await postJson<EnrollmentPayload>(
      `/api/v1/students/${student.id}/enrollments`,
      {
        enrollmentType: 'MASTER',
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: qualification.id,
        officialNumber: 'TH-001',
        enrollmentDate: '2025-01-01',
      },
      201,
    );
    const supervisor = await postJson<SupervisorPayload>(
      '/api/v1/supervisors',
      {
        fullName: 'Thesis Lead',
        academicRank: 'ASSOCIATE_PROFESSOR',
        affiliation: 'INTERNAL',
        departmentId: operatingDeptA.id,
      },
      201,
    );
    const assistant = await postJson<SupervisorPayload>(
      '/api/v1/supervisors',
      {
        fullName: 'Thesis Co-supervisor',
        academicRank: 'LECTURER',
        affiliation: 'INTERNAL',
        departmentId: operatingDeptB.id,
      },
      201,
    );
    const path = `/api/v1/enrollments/${enrollment.id}/theses`;
    const team = [{ supervisorId: supervisor.id, role: 'MAIN' }];
    const body = {
      titleAr: 'عنوان',
      titleEn: 'English title',
      registrationDate: '2025-01-01',
      team,
    };
    await request(app.getHttpServer()).get(path).expect(401);
    await request(app.getHttpServer())
      .post(path)
      .set('Cookie', staffOne.sessionCookie)
      .set('Origin', staffOne.origin)
      .send(body)
      .expect(403);
    for (const invalid of [
      { titleAr: ' ' },
      { titleEn: null },
      { registrationDate: nextOfficeDate() },
      { team: [] },
      { team: [team[0], { ...team[0], role: 'CO_SUPERVISOR' }] },
      { team: [{ supervisorId: supervisor.id, role: 'CO_SUPERVISOR' }] },
      { team: [{ ...team[0], extra: true }] },
    ]) {
      await postJson(path, { ...body, ...invalid }, 400);
    }
    const thesis = await postJson<ThesisView>(path, body, 201);
    expect(thesis).toMatchObject({
      ...body,
      enrollmentId: enrollment.id,
      withdrawnAt: null,
      version: 1,
    });
    const resource = `/api/v1/theses/${thesis.id}`;
    await patchJson(resource, { expectedVersion: 1, enrollmentId: 999 }, 400);
    const correctedTitle = `${'A'.repeat(499)}𝛼`;
    const corrected = await patchJson<ThesisView>(resource, {
      expectedVersion: 1,
      titleEn: correctedTitle,
    });
    expect(corrected).toMatchObject({ titleEn: correctedTitle, version: 2 });
    const replaced = await putJson<ThesisView>(`${resource}/team`, {
      expectedVersion: 2,
      team: [...team, { supervisorId: assistant.id, role: 'CO_SUPERVISOR' }],
    });
    expect(replaced.team).toHaveLength(2);
    await putJson(`${resource}/team`, { team }, 400);
    await putJson(
      `${resource}/team`,
      { expectedVersion: 2, team: [{ ...team[0], role: 'CO_SUPERVISOR' }] },
      400,
    );
    await putJson(`${resource}/team`, { expectedVersion: 2, team }, 409);
    const withdrawn = await postJson<ThesisView>(
      `${resource}/withdraw`,
      { expectedVersion: 3 },
      200,
    );
    expect(withdrawn).toMatchObject({
      version: 4,
      team: replaced.team,
      withdrawnAt: expect.any(String) as string,
    });
    const replacement = await postJson<ThesisView>(path, body, 201);
    expect(replacement.id).not.toBe(thesis.id);
    const read = (url: string) =>
      request(app.getHttpServer())
        .get(url)
        .set('Cookie', staffOne.sessionCookie);
    await read(resource).expect(200, { data: withdrawn });
    await read(path).expect(200, {
      items: [replacement],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    await read(`${path}?includeWithdrawn=true`).expect(200, {
      items: [replacement, withdrawn],
      total: 2,
      page: 1,
      pageSize: 20,
    });
    const history = await read(`${resource}/history`).expect(200);
    expect(history.body).toMatchObject({
      total: 4,
      items: [
        { action: 'WITHDRAWN' },
        { action: 'UPDATED' },
        { action: 'UPDATED' },
        { action: 'CREATED' },
      ],
    });
    await postJson(
      `/api/v1/students/${student.id}/archive`,
      { expectedVersion: student.version },
      200,
    );
    await patchJson(
      `/api/v1/theses/${replacement.id}`,
      { expectedVersion: 1, titleEn: 'Blocked' },
      409,
    );
    await read(resource).expect(404);
    await read(`${resource}?includeArchivedStudent=true`).expect(200, {
      data: withdrawn,
    });
    await read(`${resource}/history`).expect(404);
    const docs = await request(app.getHttpServer())
      .get('/api/docs-json')
      .expect(200);
    const { paths, components } = docs.body as OpenApiDocument;
    for (const [route, methods] of [
      ['/api/v1/enrollments/{enrollmentId}/theses', ['get', 'post']],
      ['/api/v1/theses/{id}', ['get', 'patch']],
      ['/api/v1/theses/{id}/team', ['put']],
      ['/api/v1/theses/{id}/withdraw', ['post']],
      ['/api/v1/theses/{id}/history', ['get']],
    ] as const) {
      for (const method of methods) {
        expect(paths[route][method].responses).toHaveProperty('409');
        expect(paths[route][method].security).toEqual([{ cookie: [] }]);
      }
    }
    expect(components.securitySchemes?.cookie).toMatchObject({
      in: 'cookie',
      name: 'graduate_session',
    });
    expect(
      paths['/api/v1/enrollments/{enrollmentId}/theses'].post.responses?.[
        '409'
      ],
    ).toMatchObject({
      description: expect.stringContaining(
        'THESIS_ALREADY_REGISTERED',
      ) as string,
    });
  });

  it('requires authentication and valid CSRF/Origin for enrollment routes', async () => {
    await request(app.getHttpServer()).get('/api/v1/enrollments').expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/students/1/enrollments')
      .expect(401);

    const noCsrf = await request(app.getHttpServer())
      .post('/api/v1/students/1/enrollments')
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .send({
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: 1,
        officialNumber: '001',
        enrollmentDate: '2026-10-01',
      })
      .expect(403);
    expect(noCsrf.body).toMatchObject({ code: ERROR_CODES.CSRF_INVALID });
  });

  it('enforces eligibility rules, leading-zero duplicate numbers, historical entry, date rules, and one-active limit', async () => {
    const studentOne = await createStudent(
      'Eligibility Student One',
      '29901011234201',
    );
    const studentTwo = await createStudent(
      'Eligibility Student Two',
      '29901011234202',
    );

    const s1Bachelor = await createQualification(studentOne.id, {
      degreeLevel: DegreeLevel.BACHELOR,
      equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
    });
    const s1Master = await createQualification(studentOne.id, {
      degreeLevel: DegreeLevel.MASTER,
      equivalencyStatus: EquivalencyStatus.APPROVED,
      equivalencyDecisionNumber: 'EQ-2025/10',
      equivalencyDecisionDate: '2025-07-01',
    });
    const s1PendingBachelor = await createQualification(studentOne.id, {
      degreeLevel: DegreeLevel.BACHELOR,
      equivalencyStatus: EquivalencyStatus.PENDING,
    });
    const s1ArchivedBachelor = await createQualification(studentOne.id, {
      degreeLevel: DegreeLevel.BACHELOR,
      equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
    });
    await postJson<QualificationPayload>(
      `/api/v1/qualifications/${s1ArchivedBachelor.id}/archive`,
      { expectedVersion: s1ArchivedBachelor.version },
      200,
    );

    const s2Bachelor = await createQualification(studentTwo.id, {
      degreeLevel: DegreeLevel.BACHELOR,
      equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
    });

    // Future enrollment date rejected (400)
    const futureRes = await request(app.getHttpServer())
      .post(`/api/v1/students/${studentOne.id}/enrollments`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: s1Bachelor.id,
        officialNumber: '00101',
        enrollmentDate: nextOfficeDate(),
      })
      .expect(400);
    expect(futureRes.body).toMatchObject({
      code: ERROR_CODES.VALIDATION_ERROR,
    });

    // External department rejected (409)
    const extDeptRes = await request(app.getHttpServer())
      .post(`/api/v1/students/${studentOne.id}/enrollments`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        enrollmentType: EnrollmentType.MASTER,
        departmentId: externalDept.id,
        qualifyingQualificationId: s1Bachelor.id,
        officialNumber: '00101',
        enrollmentDate: '2026-10-01',
      })
      .expect(409);
    expect(extDeptRes.body).toMatchObject({
      code: ERROR_CODES.ENROLLMENT_DEPARTMENT_NOT_IN_OPERATING_FACULTY,
    });

    // Cross-student qualification rejected (409)
    const crossStudentRes = await request(app.getHttpServer())
      .post(`/api/v1/students/${studentOne.id}/enrollments`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: s2Bachelor.id,
        officialNumber: '00101',
        enrollmentDate: '2026-10-01',
      })
      .expect(409);
    expect(crossStudentRes.body).toMatchObject({
      code: ERROR_CODES.ENROLLMENT_QUALIFICATION_STUDENT_MISMATCH,
    });

    // Archived qualification rejected (409)
    const archivedQualRes = await request(app.getHttpServer())
      .post(`/api/v1/students/${studentOne.id}/enrollments`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: s1ArchivedBachelor.id,
        officialNumber: '00101',
        enrollmentDate: '2026-10-01',
      })
      .expect(409);
    expect(archivedQualRes.body).toMatchObject({
      code: ERROR_CODES.QUALIFICATION_ARCHIVED,
    });

    // Ineligible equivalency rejected (409)
    const pendingEqRes = await request(app.getHttpServer())
      .post(`/api/v1/students/${studentOne.id}/enrollments`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: s1PendingBachelor.id,
        officialNumber: '00101',
        enrollmentDate: '2026-10-01',
      })
      .expect(409);
    expect(pendingEqRes.body).toMatchObject({
      code: ERROR_CODES.ENROLLMENT_QUALIFICATION_EQUIVALENCY_INELIGIBLE,
    });

    // PHD requires MASTER, rejects BACHELOR (409)
    const wrongLevelRes = await request(app.getHttpServer())
      .post(`/api/v1/students/${studentOne.id}/enrollments`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        enrollmentType: EnrollmentType.PHD,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: s1Bachelor.id,
        officialNumber: '00101',
        enrollmentDate: '2026-10-01',
      })
      .expect(409);
    expect(wrongLevelRes.body).toMatchObject({
      code: ERROR_CODES.ENROLLMENT_QUALIFICATION_INELIGIBLE_LEVEL,
    });

    // Historical COMPLETED without historicalIntent: true fails (400)
    await request(app.getHttpServer())
      .post(`/api/v1/students/${studentOne.id}/enrollments`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: s1Bachelor.id,
        officialNumber: '00101',
        enrollmentDate: '2024-10-01',
        status: EnrollmentStatus.COMPLETED,
        completionDate: '2026-06-01',
      })
      .expect(400);

    // Direct historical COMPLETED entry succeeds with historicalIntent: true
    const historicalCompleted = await postJson<EnrollmentPayload>(
      `/api/v1/students/${studentOne.id}/enrollments`,
      {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: s1Bachelor.id,
        officialNumber: '00101',
        enrollmentDate: '2024-10-01',
        status: EnrollmentStatus.COMPLETED,
        historicalIntent: true,
        completionDate: '2026-06-01',
      },
      201,
    );
    expect(historicalCompleted).toMatchObject({
      officialNumber: '00101',
      status: EnrollmentStatus.COMPLETED,
      completionDate: '2026-06-01',
      cancellationDate: null,
      cancellationReason: null,
      academicSupervisorId: null,
    });

    // Direct historical CANCELLED entry with optional reason & duplicate officialNumber succeeds
    const historicalCancelled = await postJson<EnrollmentPayload>(
      `/api/v1/students/${studentOne.id}/enrollments`,
      {
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: operatingDeptB.id,
        qualifyingQualificationId: s1Bachelor.id,
        officialNumber: '00101',
        enrollmentDate: '2025-10-01',
        status: EnrollmentStatus.CANCELLED,
        historicalIntent: true,
        cancellationDate: '2025-11-01',
        cancellationReason: 'Withdrew before coursework',
      },
      201,
    );
    expect(historicalCancelled).toMatchObject({
      officialNumber: '00101',
      status: EnrollmentStatus.CANCELLED,
      cancellationDate: '2025-11-01',
      cancellationReason: 'Withdrew before coursework',
    });

    // Student can now register an ACTIVE PHD enrollment using their APPROVED MASTER qualification
    const activePhd = await postJson<EnrollmentPayload>(
      `/api/v1/students/${studentOne.id}/enrollments`,
      {
        enrollmentType: EnrollmentType.PHD,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: s1Master.id,
        officialNumber: '00101',
        enrollmentDate: '2026-10-01',
      },
      201,
    );
    expect(activePhd.status).toBe(EnrollmentStatus.ACTIVE);

    // Second ACTIVE enrollment for the same student is rejected (409)
    const secondActiveRes = await request(app.getHttpServer())
      .post(`/api/v1/students/${studentOne.id}/enrollments`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: operatingDeptB.id,
        qualifyingQualificationId: s1Bachelor.id,
        officialNumber: '00202',
        enrollmentDate: '2026-10-05',
      })
      .expect(409);
    expect(secondActiveRes.body).toMatchObject({
      code: ERROR_CODES.STUDENT_ACTIVE_ENROLLMENT_EXISTS,
    });

    // Same official number allowed on another student
    const s2Active = await postJson<EnrollmentPayload>(
      `/api/v1/students/${studentTwo.id}/enrollments`,
      {
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: s2Bachelor.id,
        officialNumber: '00101',
        enrollmentDate: '2026-10-01',
      },
      201,
    );
    expect(s2Active.officialNumber).toBe('00101');
  });

  it('protects referenced qualifying qualifications across active and ended enrollments, allows admission-basis swap, and manages lifecycle/history/archive rules', async () => {
    const student = await createStudent(
      'Lifecycle & Protection Student',
      '29802021234203',
    );
    const qualOne = await createQualification(student.id, {
      degreeLevel: DegreeLevel.BACHELOR,
      overallGrade: 'Good',
      equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
    });
    const qualTwo = await createQualification(student.id, {
      degreeLevel: DegreeLevel.BACHELOR,
      overallGrade: 'Very Good',
      equivalencyStatus: EquivalencyStatus.APPROVED,
      equivalencyDecisionNumber: 'EQ-2026/22',
      equivalencyDecisionDate: '2026-02-01',
    });
    const qualMaster = await createQualification(student.id, {
      degreeLevel: DegreeLevel.MASTER,
      equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
    });

    const enrollment = await postJson<EnrollmentPayload>(
      `/api/v1/students/${student.id}/enrollments`,
      {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: qualOne.id,
        officialNumber: '00555/2026',
        enrollmentDate: '2026-09-01',
      },
      201,
    );

    // Complete enrollment -> creates zero extra qualifications
    const completed = await putJson<EnrollmentPayload>(
      `/api/v1/enrollments/${enrollment.id}/status`,
      {
        expectedVersion: enrollment.version,
        status: EnrollmentStatus.COMPLETED,
        completionDate: '2026-11-10',
      },
      200,
    );
    expect(completed).toMatchObject({
      status: EnrollmentStatus.COMPLETED,
      completionDate: '2026-11-10',
      version: 2,
    });
    const studentQualsAfterComplete = await request(app.getHttpServer())
      .get(`/api/v1/students/${student.id}/qualifications`)
      .set('Cookie', staffOne.sessionCookie)
      .expect(200);
    expect((studentQualsAfterComplete.body as { total: number }).total).toBe(3);

    // Even when enrollment is COMPLETED, qualOne cannot be archived or edited into ineligibility
    const archiveBlocked = await request(app.getHttpServer())
      .post(`/api/v1/qualifications/${qualOne.id}/archive`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({ expectedVersion: qualOne.version })
      .expect(409);
    expect(archiveBlocked.body).toMatchObject({
      code: ERROR_CODES.QUALIFICATION_REFERENCED_BY_ENROLLMENT,
    });

    const levelBlocked = await request(app.getHttpServer())
      .patch(`/api/v1/qualifications/${qualOne.id}`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        expectedVersion: qualOne.version,
        degreeLevel: DegreeLevel.MASTER,
      })
      .expect(409);
    expect(levelBlocked.body).toMatchObject({
      code: ERROR_CODES.QUALIFICATION_REFERENCED_BY_ENROLLMENT,
    });

    const eqBlocked = await request(app.getHttpServer())
      .patch(`/api/v1/qualifications/${qualOne.id}`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        expectedVersion: qualOne.version,
        equivalencyStatus: EquivalencyStatus.REJECTED,
      })
      .expect(409);
    expect(eqBlocked.body).toMatchObject({
      code: ERROR_CODES.QUALIFICATION_REFERENCED_BY_ENROLLMENT,
    });

    // Non-invalidating metadata edit and valid equivalency upgrade (NOT_REQUIRED -> APPROVED) are allowed
    const qualOneUpdated = await patchJson<QualificationPayload>(
      `/api/v1/qualifications/${qualOne.id}`,
      {
        expectedVersion: qualOne.version,
        overallGrade: 'Good+',
        equivalencyStatus: EquivalencyStatus.APPROVED,
        equivalencyDecisionNumber: 'EQ-2026/77',
        equivalencyDecisionDate: '2026-03-01',
      },
    );
    expect(qualOneUpdated.version).toBe(2);

    // Swap admission basis on the enrollment to qualTwo
    const swapped = await patchJson<EnrollmentPayload>(
      `/api/v1/enrollments/${completed.id}`,
      {
        expectedVersion: completed.version,
        qualifyingQualificationId: qualTwo.id,
        departmentId: operatingDeptB.id,
      },
    );
    expect(swapped).toMatchObject({
      qualifyingQualificationId: qualTwo.id,
      departmentId: operatingDeptB.id,
      version: 3,
    });

    // Now qualOne is no longer referenced and can be archived
    const archivedQualOne = await postJson<QualificationPayload>(
      `/api/v1/qualifications/${qualOne.id}/archive`,
      { expectedVersion: qualOneUpdated.version },
      200,
    );
    expect(archivedQualOne.archivedAt).not.toBeNull();

    // Correct enrollment to CANCELLED -> obsolete completionDate cleared on row, preserved in history
    const cancelled = await putJson<EnrollmentPayload>(
      `/api/v1/enrollments/${swapped.id}/status`,
      {
        expectedVersion: swapped.version,
        status: EnrollmentStatus.CANCELLED,
        cancellationDate: '2026-11-15',
        cancellationReason: 'Entered completion prematurely',
        historicalIntent: true,
      },
      200,
      staffTwo,
    );
    expect(cancelled).toMatchObject({
      status: EnrollmentStatus.CANCELLED,
      completionDate: null,
      cancellationDate: '2026-11-15',
      cancellationReason: 'Entered completion prematurely',
      version: 4,
    });

    // Create another ACTIVE enrollment for the same student -> returning `cancelled` to ACTIVE must fail with STUDENT_ACTIVE_ENROLLMENT_EXISTS
    const activePhd = await postJson<EnrollmentPayload>(
      `/api/v1/students/${student.id}/enrollments`,
      {
        enrollmentType: EnrollmentType.PHD,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: qualMaster.id,
        officialNumber: '00666/2026',
        enrollmentDate: '2026-11-20',
      },
      201,
    );
    const reactivateBlocked = await request(app.getHttpServer())
      .put(`/api/v1/enrollments/${cancelled.id}/status`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        expectedVersion: cancelled.version,
        status: EnrollmentStatus.ACTIVE,
      })
      .expect(409);
    expect(reactivateBlocked.body).toMatchObject({
      code: ERROR_CODES.STUDENT_ACTIVE_ENROLLMENT_EXISTS,
    });

    // Stale version fails on PATCH
    const stalePatch = await request(app.getHttpServer())
      .patch(`/api/v1/enrollments/${cancelled.id}`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        expectedVersion: 1,
        officialNumber: '00777',
      })
      .expect(409);
    expect(stalePatch.body).toMatchObject({ code: ERROR_CODES.STALE_VERSION });

    // Moving enrollmentDate past existing cancellationDate fails (400)
    await request(app.getHttpServer())
      .patch(`/api/v1/enrollments/${cancelled.id}`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        expectedVersion: cancelled.version,
        enrollmentDate: '2026-11-20',
      })
      .expect(400);

    // Archive student -> blocks mutations and hides enrollments by default
    const archivedStudent = await postJson<StudentPayload>(
      `/api/v1/students/${student.id}/archive`,
      { expectedVersion: student.version },
      200,
    );

    await request(app.getHttpServer())
      .get(`/api/v1/enrollments/${cancelled.id}`)
      .set('Cookie', staffOne.sessionCookie)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/api/v1/enrollments/${cancelled.id}/history`)
      .set('Cookie', staffOne.sessionCookie)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/api/v1/students/${student.id}/enrollments`)
      .set('Cookie', staffOne.sessionCookie)
      .expect(404);

    // Explicit archive flags reveal them
    await request(app.getHttpServer())
      .get(`/api/v1/enrollments/${cancelled.id}?includeArchivedStudent=true`)
      .set('Cookie', staffOne.sessionCookie)
      .expect(200);
    const archivedList = await request(app.getHttpServer())
      .get(
        `/api/v1/enrollments?studentId=${student.id}&includeArchivedStudents=true`,
      )
      .set('Cookie', staffOne.sessionCookie)
      .expect(200);
    expect((archivedList.body as { total: number }).total).toBe(2);

    const blockedMutation = await request(app.getHttpServer())
      .patch(`/api/v1/enrollments/${activePhd.id}`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        expectedVersion: activePhd.version,
        officialNumber: '00999',
      })
      .expect(409);
    expect(blockedMutation.body).toMatchObject({
      code: ERROR_CODES.STUDENT_ARCHIVED,
    });

    // Restore student -> unblocks mutations & visibility
    await postJson<StudentPayload>(
      `/api/v1/students/${student.id}/restore`,
      { expectedVersion: archivedStudent.version },
      200,
    );
    await request(app.getHttpServer())
      .get(`/api/v1/enrollments/${cancelled.id}`)
      .set('Cookie', staffOne.sessionCookie)
      .expect(200);

    // History newest-first preserves obsolete completionDate and staffTwo attribution
    const historyRes = await request(app.getHttpServer())
      .get(`/api/v1/enrollments/${cancelled.id}/history`)
      .set('Cookie', staffOne.sessionCookie)
      .expect(200);
    const historyBody = historyRes.body as {
      items: HistoryPayload[];
      total: number;
    };
    expect(historyBody.total).toBe(4);
    expect(historyBody.items.map((h) => h.action)).toEqual([
      'STATUS_CHANGED',
      'UPDATED',
      'STATUS_CHANGED',
      'CREATED',
    ]);
    expect(historyBody.items[0].staffUser?.id).toBe(staffTwo.user.id);
    expect(historyBody.items[0].before).toMatchObject({
      status: 'COMPLETED',
      completionDate: '2026-11-10',
    });
    expect(historyBody.items[0].after).toMatchObject({
      status: 'CANCELLED',
      completionDate: null,
      historicalIntent: true,
    });

    // Filtering by leading-zero officialNumber and no DELETE route
    const filteredList = await request(app.getHttpServer())
      .get(
        `/api/v1/enrollments?studentId=${student.id}&officialNumber=00555&sortBy=officialNumber&sortOrder=asc`,
      )
      .set('Cookie', staffOne.sessionCookie)
      .expect(200);
    expect(
      (filteredList.body as { items: EnrollmentPayload[] }).items.map(
        (e) => e.id,
      ),
    ).toEqual([cancelled.id]);

    await request(app.getHttpServer())
      .delete(`/api/v1/enrollments/${cancelled.id}`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .expect(404);
  });

  it('assigns, replaces, and clears professional academic supervisors and enforces correction guard via HTTP', async () => {
    const internalProf = await postJson<SupervisorPayload>(
      '/api/v1/supervisors',
      {
        fullName: 'Dr. E2E Internal Prof',
        academicRank: AcademicRank.PROFESSOR,
        affiliation: SupervisorAffiliation.INTERNAL,
        departmentId: operatingDeptA.id,
      },
      201,
    );
    const internalLecturer = await postJson<SupervisorPayload>(
      '/api/v1/supervisors',
      {
        fullName: 'Dr. E2E Internal Assoc Lecturer',
        academicRank: AcademicRank.ASSOCIATE_LECTURER,
        affiliation: SupervisorAffiliation.INTERNAL,
        departmentId: operatingDeptB.id,
      },
      201,
    );
    const externalSup = await postJson<SupervisorPayload>(
      '/api/v1/supervisors',
      {
        fullName: 'Dr. E2E External',
        academicRank: AcademicRank.PROFESSOR,
        affiliation: SupervisorAffiliation.EXTERNAL,
        workplace: 'External E2E University',
      },
      201,
    );

    const profStudent = await createStudent(
      'E2E Prof Student',
      '29601011234901',
    );
    const profBachelor = await createQualification(profStudent.id, {
      degreeLevel: DegreeLevel.BACHELOR,
      equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
    });
    const profEnrollment = await postJson<EnrollmentPayload>(
      `/api/v1/students/${profStudent.id}/enrollments`,
      {
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: profBachelor.id,
        officialNumber: 'PROF-E2E-01',
        enrollmentDate: '2026-10-01',
      },
      201,
    );

    const masterStudent = await createStudent(
      'E2E Master Student',
      '29601011234902',
    );
    const masterBachelor = await createQualification(masterStudent.id, {
      degreeLevel: DegreeLevel.BACHELOR,
      equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
    });
    const masterEnrollment = await postJson<EnrollmentPayload>(
      `/api/v1/students/${masterStudent.id}/enrollments`,
      {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptA.id,
        qualifyingQualificationId: masterBachelor.id,
        officialNumber: 'MSC-E2E-01',
        enrollmentDate: '2026-10-01',
      },
      201,
    );

    // Assign
    const assigned = await putJson<EnrollmentPayload>(
      `/api/v1/enrollments/${profEnrollment.id}/academic-supervisor`,
      {
        expectedVersion: profEnrollment.version,
        supervisorId: internalProf.id,
      },
      200,
    );
    expect(assigned.academicSupervisorId).toBe(internalProf.id);
    expect(assigned.version).toBe(2);

    // Correction guard wired through AppModule blocks INTERNAL -> EXTERNAL while assigned
    const guardConflict = await request(app.getHttpServer())
      .patch(`/api/v1/supervisors/${internalProf.id}`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        expectedVersion: internalProf.version,
        affiliation: SupervisorAffiliation.EXTERNAL,
        workplace: 'Switched External University',
      })
      .expect(409);
    expect(guardConflict.body).toMatchObject({
      code: ERROR_CODES.SUPERVISOR_CORRECTION_CONFLICT,
    });

    // Replace
    const replaced = await putJson<EnrollmentPayload>(
      `/api/v1/enrollments/${profEnrollment.id}/academic-supervisor`,
      {
        expectedVersion: assigned.version,
        supervisorId: internalLecturer.id,
      },
      200,
    );
    expect(replaced.academicSupervisorId).toBe(internalLecturer.id);
    expect(replaced.version).toBe(3);

    // Clear
    const cleared = await putJson<EnrollmentPayload>(
      `/api/v1/enrollments/${profEnrollment.id}/academic-supervisor`,
      {
        expectedVersion: replaced.version,
        supervisorId: null,
      },
      200,
    );
    expect(cleared.academicSupervisorId).toBeNull();
    expect(cleared.version).toBe(4);

    // Error cases
    const masterRes = await request(app.getHttpServer())
      .put(`/api/v1/enrollments/${masterEnrollment.id}/academic-supervisor`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        expectedVersion: masterEnrollment.version,
        supervisorId: internalProf.id,
      })
      .expect(409);
    expect(masterRes.body).toMatchObject({
      code: ERROR_CODES.ENROLLMENT_ACADEMIC_SUPERVISOR_TYPE_CONFLICT,
    });

    const externalRes = await request(app.getHttpServer())
      .put(`/api/v1/enrollments/${profEnrollment.id}/academic-supervisor`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        expectedVersion: cleared.version,
        supervisorId: externalSup.id,
      })
      .expect(409);
    expect(externalRes.body).toMatchObject({
      code: ERROR_CODES.ACADEMIC_SUPERVISOR_NOT_INTERNAL,
    });

    const staleRes = await request(app.getHttpServer())
      .put(`/api/v1/enrollments/${profEnrollment.id}/academic-supervisor`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        expectedVersion: 1,
        supervisorId: internalProf.id,
      })
      .expect(409);
    expect(staleRes.body).toMatchObject({
      code: ERROR_CODES.STALE_VERSION,
    });

    const missingSupRes = await request(app.getHttpServer())
      .put(`/api/v1/enrollments/${profEnrollment.id}/academic-supervisor`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .set('X-CSRF-Token', staffOne.csrfToken)
      .send({
        expectedVersion: cleared.version,
      })
      .expect(400);
    expect(missingSupRes.body).toMatchObject({
      code: ERROR_CODES.VALIDATION_ERROR,
    });

    const noCsrfRes = await request(app.getHttpServer())
      .put(`/api/v1/enrollments/${profEnrollment.id}/academic-supervisor`)
      .set('Origin', staffOne.origin)
      .set('Cookie', staffOne.sessionCookie)
      .send({
        expectedVersion: cleared.version,
        supervisorId: internalProf.id,
      })
      .expect(403);
    expect(noCsrfRes.body).toMatchObject({
      code: ERROR_CODES.CSRF_INVALID,
    });
  });

  it('publishes all enrollment routes and DTO schemas in OpenAPI with error mappings and no delete/archive routes', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/docs-json')
      .expect(200);
    const doc = response.body as OpenApiDocument;

    for (const [path, methods] of [
      ['/api/v1/students/{studentId}/enrollments', ['get', 'post']],
      ['/api/v1/enrollments', ['get']],
      ['/api/v1/enrollments/{id}', ['get', 'patch']],
      ['/api/v1/enrollments/{id}/status', ['put']],
      ['/api/v1/enrollments/{id}/academic-supervisor', ['put']],
      ['/api/v1/enrollments/{id}/history', ['get']],
    ] as const) {
      expect(doc.paths[path]).toBeDefined();
      for (const method of methods) {
        expect(doc.paths[path][method]).toBeDefined();
        for (const status of ['400', '401', '403', '404', '409']) {
          expect(doc.paths[path][method].responses?.[status]).toBeDefined();
        }
      }
    }

    expect(doc.paths['/api/v1/enrollments/{id}']?.delete).toBeUndefined();
    expect(doc.paths['/api/v1/enrollments/{id}/archive']).toBeUndefined();
    expect(doc.paths['/api/v1/enrollments/{id}/restore']).toBeUndefined();

    expect(
      doc.components.schemas['UpdateEnrollmentAcademicSupervisorDto'],
    ).toBeDefined();

    const enrollmentSchema = doc.components.schemas['EnrollmentDto'];
    expect(enrollmentSchema).toBeDefined();
    for (const field of [
      'id',
      'studentId',
      'enrollmentType',
      'departmentId',
      'qualifyingQualificationId',
      'officialNumber',
      'enrollmentDate',
      'status',
      'completionDate',
      'cancellationDate',
      'cancellationReason',
      'academicSupervisorId',
      'version',
      'createdAt',
      'updatedAt',
    ]) {
      expect(enrollmentSchema.properties).toHaveProperty(field);
    }
  });
});
