import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../common/errors/api-error';
import { ERROR_CODES } from '../common/errors/error-codes';
import type {
  EnrollmentType,
  Supervisor,
  SupervisorRole,
  ThesisSupervisor,
} from '../generated/prisma/client';
import {
  validatePositiveInt4,
  validationError,
} from '../students/students.validation';
import { supervisorDeactivatedError } from './enrollments.validation';

export type TeamMember = Pick<ThesisSupervisor, 'supervisorId' | 'role'>;
type SupervisorEligibility = Pick<
  Supervisor,
  'academicRank' | 'affiliation' | 'deactivatedAt' | 'externalApprovalStatus'
>;

export function validateTeam(team: TeamMember[]): TeamMember[] {
  if (!Array.isArray(team) || team.length < 1 || team.length > 4) {
    throw validationError(
      'team',
      'Submit a complete team of one to four members',
    );
  }
  const members = team.map((member) => {
    if (!member || !['MAIN', 'CO_SUPERVISOR'].includes(member.role)) {
      throw validationError(
        'team',
        'Each team member must have a MAIN or CO_SUPERVISOR role',
      );
    }
    return {
      supervisorId: validatePositiveInt4(member.supervisorId, 'supervisorId'),
      role: member.role,
    };
  });
  if (
    new Set(members.map((member) => member.supervisorId)).size !==
    members.length
  ) {
    throw validationError('team', 'A supervisor cannot appear twice on a team');
  }
  assertExactlyOneMain(members);
  return members;
}

export function assertExactlyOneMain(team: TeamMember[]) {
  if (team.filter((member) => member.role === 'MAIN').length !== 1) {
    throw validationError(
      'team',
      'A team requires exactly one main supervisor',
    );
  }
}

export function assertTeamFitsEnrollment(type: EnrollmentType, size: number) {
  if (type === 'PROFESSIONAL') {
    throw new ApiError(
      HttpStatus.CONFLICT,
      ERROR_CODES.THESIS_ENROLLMENT_INELIGIBLE,
      'Only MASTER and PHD enrollments can register a thesis',
    );
  }
  const max = type === 'MASTER' ? 3 : 4;
  if (size < 1 || size > max) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      ERROR_CODES.THESIS_TEAM_SIZE,
      `${type} thesis teams require between 1 and ${max} supervisors`,
    );
  }
}

export function canLeadThesis(
  supervisor: Pick<Supervisor, 'affiliation' | 'academicRank'>,
) {
  return (
    supervisor.affiliation === 'INTERNAL' &&
    (supervisor.academicRank === 'PROFESSOR' ||
      supervisor.academicRank === 'ASSOCIATE_PROFESSOR')
  );
}

export function assertAppointmentEligible(
  supervisor: SupervisorEligibility,
  role: SupervisorRole,
  previousRole?: SupervisorRole,
) {
  if (role === 'MAIN' && !canLeadThesis(supervisor)) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      ERROR_CODES.THESIS_SUPERVISOR_INELIGIBLE,
      'The main supervisor must be an internal professor or associate professor',
    );
  }
  if (role === previousRole) return;
  if (supervisor.deactivatedAt !== null) throw supervisorDeactivatedError();
  if (
    supervisor.affiliation === 'EXTERNAL' &&
    supervisor.externalApprovalStatus !== 'APPROVED'
  ) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      ERROR_CODES.THESIS_SUPERVISOR_INELIGIBLE,
      'External supervisors need approval before appointment',
    );
  }
}
