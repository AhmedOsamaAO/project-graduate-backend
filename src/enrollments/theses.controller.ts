import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiConflictResponse,
  ApiExtraModels,
  ApiHeader,
  ApiOperation,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { ChangeHistoryEntryDto } from '../change-history/dto/change-history.dto';
import { ERROR_CODES, type ErrorCode } from '../common/errors/error-codes';
import {
  ApiCommonErrorResponses,
  ApiCreatedDataResponse,
  ApiDataResponse,
  ApiErrorDto,
  ApiPageResponse,
} from '../common/http/api-response.decorators';
import { ParsePositiveIntPipe } from '../common/http/parse-positive-int.pipe';
import { CurrentSession } from '../staff-access/current-session.decorator';
import type { AuthenticatedSession } from '../staff-access/staff-auth.service';
import {
  CorrectThesisDto,
  EnrollmentThesesQueryDto,
  GetThesisQueryDto,
  RegisterThesisDto,
  ReplaceThesisTeamDto,
  ThesisDto,
  ThesisHistoryQueryDto,
  VersionedThesisCommandDto,
} from './dto/theses.dto';
import { ThesesService } from './theses.service';

const thesisSchema = { $ref: getSchemaPath(ThesisDto) };
const csrfHeader = {
  name: 'X-CSRF-Token',
  required: true,
  description: 'Active session CSRF token',
};
const enrollmentConflicts = [
  ERROR_CODES.STUDENT_ARCHIVED,
  ERROR_CODES.ENROLLMENT_ENDED,
  ERROR_CODES.RETRYABLE_CONFLICT,
] as const;
const teamConflicts = [
  ERROR_CODES.THESIS_ENROLLMENT_INELIGIBLE,
  ERROR_CODES.THESIS_TEAM_SIZE,
  ERROR_CODES.THESIS_SUPERVISOR_INELIGIBLE,
  ERROR_CODES.SUPERVISOR_DEACTIVATED,
] as const;

function ApiThesisConflicts(...codes: ErrorCode[]) {
  return ApiConflictResponse({
    description: `Possible error codes: ${codes.join(', ')}.`,
    type: ApiErrorDto,
  });
}

@ApiTags('theses')
@ApiCookieAuth()
@ApiCommonErrorResponses()
@ApiExtraModels(ThesisDto)
@Controller('enrollments/:enrollmentId/theses')
export class EnrollmentThesesController {
  constructor(private readonly theses: ThesesService) {}

  @Post()
  @ApiOperation({
    summary: 'Register a thesis and its complete supervision team',
  })
  @ApiHeader(csrfHeader)
  @ApiThesisConflicts(
    ...enrollmentConflicts,
    ...teamConflicts,
    ERROR_CODES.THESIS_ALREADY_REGISTERED,
    ERROR_CODES.THESIS_REGISTRATION_DATE_CONFLICT,
  )
  @ApiCreatedDataResponse(thesisSchema, 'Registered thesis')
  register(
    @Param('enrollmentId', ParsePositiveIntPipe) id: number,
    @Body() body: RegisterThesisDto,
    @CurrentSession() session: AuthenticatedSession,
  ) {
    return this.theses.register({ staffUserId: session.user.id }, id, body);
  }

  @Get()
  @ApiOperation({ summary: 'List theses for an enrollment, newest ID first' })
  @ApiPageResponse(thesisSchema, 'Paged theses')
  list(
    @Param('enrollmentId', ParsePositiveIntPipe) id: number,
    @Query() query: EnrollmentThesesQueryDto,
  ) {
    return this.theses.list(id, query);
  }
}

@ApiTags('theses')
@ApiCookieAuth()
@ApiCommonErrorResponses()
@ApiExtraModels(ThesisDto, ChangeHistoryEntryDto)
@Controller('theses')
export class ThesesController {
  constructor(private readonly theses: ThesesService) {}

  @Get(':id')
  @ApiOperation({
    summary: 'Get a registered or withdrawn thesis with its team',
  })
  @ApiDataResponse(thesisSchema)
  get(
    @Param('id', ParsePositiveIntPipe) id: number,
    @Query() query: GetThesisQueryDto,
  ) {
    return this.theses.get(id, query);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Correct thesis titles or registration date' })
  @ApiHeader(csrfHeader)
  @ApiThesisConflicts(
    ...enrollmentConflicts,
    ERROR_CODES.STALE_VERSION,
    ERROR_CODES.THESIS_WITHDRAWN,
    ERROR_CODES.THESIS_REGISTRATION_DATE_CONFLICT,
  )
  @ApiDataResponse(thesisSchema)
  correct(
    @Param('id', ParsePositiveIntPipe) id: number,
    @Body() body: CorrectThesisDto,
    @CurrentSession() session: AuthenticatedSession,
  ) {
    return this.theses.correct({ staffUserId: session.user.id }, id, body);
  }

  @Put(':id/team')
  @ApiOperation({ summary: 'Replace the entire supervision team atomically' })
  @ApiHeader(csrfHeader)
  @ApiThesisConflicts(
    ...enrollmentConflicts,
    ...teamConflicts,
    ERROR_CODES.STALE_VERSION,
    ERROR_CODES.THESIS_WITHDRAWN,
  )
  @ApiDataResponse(thesisSchema)
  replaceTeam(
    @Param('id', ParsePositiveIntPipe) id: number,
    @Body() body: ReplaceThesisTeamDto,
    @CurrentSession() session: AuthenticatedSession,
  ) {
    return this.theses.replaceTeam({ staffUserId: session.user.id }, id, body);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Withdraw the thesis, retaining its record and supervision team',
  })
  @ApiHeader(csrfHeader)
  @ApiThesisConflicts(
    ...enrollmentConflicts,
    ERROR_CODES.STALE_VERSION,
    ERROR_CODES.THESIS_ALREADY_WITHDRAWN,
  )
  @ApiDataResponse(thesisSchema)
  withdraw(
    @Param('id', ParsePositiveIntPipe) id: number,
    @Body() body: VersionedThesisCommandDto,
    @CurrentSession() session: AuthenticatedSession,
  ) {
    return this.theses.withdraw({ staffUserId: session.user.id }, id, body);
  }

  @Get(':id/history')
  @ApiOperation({ summary: 'List thesis changes, newest first' })
  @ApiPageResponse(
    { $ref: getSchemaPath(ChangeHistoryEntryDto) },
    'Paged thesis history',
  )
  history(
    @Param('id', ParsePositiveIntPipe) id: number,
    @Query() query: ThesisHistoryQueryDto,
  ) {
    return this.theses.history(id, query);
  }
}
