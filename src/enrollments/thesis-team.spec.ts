import {
  assertAppointmentEligible,
  assertTeamFitsEnrollment,
} from './thesis-team';

describe('thesis supervision team limits', () => {
  it('allows four members only for a PhD and none for a professional enrollment', () => {
    expect(() => assertTeamFitsEnrollment('PHD', 4)).not.toThrow();
    expect(() => assertTeamFitsEnrollment('MASTER', 3)).not.toThrow();
    for (const size of [0, 4]) {
      expect(() => assertTeamFitsEnrollment('MASTER', size)).toThrow();
    }
    expect(() => assertTeamFitsEnrollment('PHD', 5)).toThrow();
    expect(() => assertTeamFitsEnrollment('PROFESSIONAL', 1)).toThrow();
  });
});

describe('thesis appointments', () => {
  it('requires current approval for new external co-supervisors, regardless of rank', () => {
    const external = {
      affiliation: 'EXTERNAL',
      academicRank: 'ASSOCIATE_LECTURER',
      deactivatedAt: null,
    } as const;
    for (const externalApprovalStatus of ['PENDING', 'REJECTED'] as const) {
      expect(() =>
        assertAppointmentEligible(
          { ...external, externalApprovalStatus },
          'CO_SUPERVISOR',
        ),
      ).toThrow();
    }
    const approved = {
      ...external,
      externalApprovalStatus: 'APPROVED',
    } as const;
    expect(() =>
      assertAppointmentEligible(approved, 'CO_SUPERVISOR'),
    ).not.toThrow();
    expect(() =>
      assertAppointmentEligible(
        { ...approved, academicRank: 'PROFESSOR' },
        'MAIN',
      ),
    ).toThrow();
  });
  it('retains an external co-supervisor after approval loss and deactivation, but prevents reappointment', () => {
    const supervisor = {
      affiliation: 'EXTERNAL',
      academicRank: 'LECTURER',
      externalApprovalStatus: 'REJECTED',
      deactivatedAt: new Date(),
    } as const;
    expect(() =>
      assertAppointmentEligible(supervisor, 'CO_SUPERVISOR', 'CO_SUPERVISOR'),
    ).not.toThrow();
    expect(() =>
      assertAppointmentEligible(supervisor, 'CO_SUPERVISOR', undefined),
    ).toThrow();
    expect(() =>
      assertAppointmentEligible(supervisor, 'MAIN', 'CO_SUPERVISOR'),
    ).toThrow();
  });
});
