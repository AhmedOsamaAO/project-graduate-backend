import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiHeader,
  ApiOperation,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { ChangeHistoryEntryView } from '../change-history/change-history';
import {
  ChangeHistoryEntryDto,
  HistoryStaffActorDto,
} from '../change-history/dto/change-history.dto';
import {
  ApiCommonErrorResponses,
  ApiCreatedDataResponse,
  ApiDataResponse,
  ApiPageResponse,
} from '../common/http/api-response.decorators';
import type { PageResult } from '../common/http/page';
import { ParsePositiveIntPipe } from '../common/http/parse-positive-int.pipe';
import { CurrentSession } from '../staff-access/current-session.decorator';
import type { AuthenticatedSession } from '../staff-access/staff-auth.service';
import {
  CreateEnrollmentDto,
  EnrollmentDto,
  EnrollmentHistoryQueryDto,
  GetEnrollmentQueryDto,
  ListEnrollmentsQueryDto,
  ListStudentEnrollmentsQueryDto,
  UpdateEnrollmentAcademicSupervisorDto,
  UpdateEnrollmentDto,
  UpdateEnrollmentStatusDto,
} from './dto/enrollments.dto';
import { EnrollmentsService } from './enrollments.service';
import type { EnrollmentView } from './enrollments.views';

@ApiTags('enrollments')
@ApiCookieAuth('graduate_session')
@ApiCommonErrorResponses()
@ApiExtraModels(EnrollmentDto)
@Controller('students/:studentId/enrollments')
export class StudentEnrollmentsController {
  constructor(private readonly enrollments: EnrollmentsService) {}

  @Get()
  @ApiOperation({
    summary: "List a student's postgraduate enrollments",
  })
  @ApiPageResponse(
    { $ref: getSchemaPath(EnrollmentDto) },
    'Paged student enrollments',
  )
  list(
    @Param('studentId', ParsePositiveIntPipe) studentId: number,
    @Query() query: ListStudentEnrollmentsQueryDto,
  ): Promise<PageResult<EnrollmentView>> {
    return this.enrollments.listStudentEnrollments(studentId, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Register a postgraduate enrollment for a student',
  })
  @ApiHeader({
    name: 'X-CSRF-Token',
    required: true,
    description: 'Active session CSRF token',
  })
  @ApiCreatedDataResponse(
    { $ref: getSchemaPath(EnrollmentDto) },
    'Created enrollment record',
  )
  create(
    @CurrentSession() session: AuthenticatedSession,
    @Param('studentId', ParsePositiveIntPipe) studentId: number,
    @Body() body: CreateEnrollmentDto,
  ): Promise<EnrollmentView> {
    return this.enrollments.createEnrollment(
      { staffUserId: session.user.id },
      studentId,
      body,
    );
  }
}

@ApiTags('enrollments')
@ApiCookieAuth('graduate_session')
@ApiCommonErrorResponses()
@ApiExtraModels(EnrollmentDto, ChangeHistoryEntryDto, HistoryStaffActorDto)
@Controller('enrollments')
export class EnrollmentsController {
  constructor(private readonly enrollments: EnrollmentsService) {}

  @Get()
  @ApiOperation({
    summary: 'List and filter postgraduate enrollments across students',
  })
  @ApiPageResponse({ $ref: getSchemaPath(EnrollmentDto) }, 'Paged enrollments')
  list(
    @Query() query: ListEnrollmentsQueryDto,
  ): Promise<PageResult<EnrollmentView>> {
    return this.enrollments.listEnrollments(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get an enrollment record by ID' })
  @ApiDataResponse({ $ref: getSchemaPath(EnrollmentDto) }, 'Enrollment record')
  get(
    @Param('id', ParsePositiveIntPipe) id: number,
    @Query() query: GetEnrollmentQueryDto,
  ): Promise<EnrollmentView> {
    return this.enrollments.getEnrollment(id, {
      includeArchivedStudent: query.includeArchivedStudent,
    });
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Correct an enrollment record (including changing qualifying qualification)',
  })
  @ApiHeader({
    name: 'X-CSRF-Token',
    required: true,
    description: 'Active session CSRF token',
  })
  @ApiDataResponse(
    { $ref: getSchemaPath(EnrollmentDto) },
    'Updated enrollment record',
  )
  update(
    @CurrentSession() session: AuthenticatedSession,
    @Param('id', ParsePositiveIntPipe) id: number,
    @Body() body: UpdateEnrollmentDto,
  ): Promise<EnrollmentView> {
    return this.enrollments.updateEnrollment(
      { staffUserId: session.user.id },
      id,
      body,
    );
  }

  @Put(':id/status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Transition or correct an enrollment status (ACTIVE, COMPLETED, CANCELLED)',
  })
  @ApiHeader({
    name: 'X-CSRF-Token',
    required: true,
    description: 'Active session CSRF token',
  })
  @ApiDataResponse(
    { $ref: getSchemaPath(EnrollmentDto) },
    'Updated enrollment status',
  )
  changeStatus(
    @CurrentSession() session: AuthenticatedSession,
    @Param('id', ParsePositiveIntPipe) id: number,
    @Body() body: UpdateEnrollmentStatusDto,
  ): Promise<EnrollmentView> {
    return this.enrollments.changeEnrollmentStatus(
      { staffUserId: session.user.id },
      id,
      body,
    );
  }

  @Put(':id/academic-supervisor')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Assign, replace, or clear the academic supervisor of a PROFESSIONAL enrollment',
  })
  @ApiHeader({
    name: 'X-CSRF-Token',
    required: true,
    description: 'Active session CSRF token',
  })
  @ApiDataResponse({ $ref: getSchemaPath(EnrollmentDto) }, 'Updated enrollment')
  changeAcademicSupervisor(
    @CurrentSession() session: AuthenticatedSession,
    @Param('id', ParsePositiveIntPipe) id: number,
    @Body() body: UpdateEnrollmentAcademicSupervisorDto,
  ): Promise<EnrollmentView> {
    return this.enrollments.changeAcademicSupervisor(
      { staffUserId: session.user.id },
      id,
      body,
    );
  }

  @Get(':id/history')
  @ApiOperation({
    summary: 'List change history for an enrollment record (newest first)',
  })
  @ApiPageResponse(
    { $ref: getSchemaPath(ChangeHistoryEntryDto) },
    'Paged change history entries',
  )
  history(
    @Param('id', ParsePositiveIntPipe) id: number,
    @Query() query: EnrollmentHistoryQueryDto,
  ): Promise<PageResult<ChangeHistoryEntryView>> {
    return this.enrollments.getEnrollmentHistory(id, query);
  }
}
