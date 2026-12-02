import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { PageQueryDto } from '../../common/http/page-query.dto';
import { MAX_POSTGRES_INT4 } from '../../common/http/parse-positive-int.pipe';
import {
  EnrollmentStatus,
  EnrollmentType,
} from '../../generated/prisma/client';
import {
  IsCalendarDate,
  NoControlChars,
  OptionalIncludeArchivedField,
  OptionalNullableCalendarDateField,
  OptionalNullableTextField,
  OptionalQueryPositiveInt4Field,
  PositiveInt4Field,
  TrimOptionalQueryString,
  TrimString,
} from '../../students/dto/dto-decorators';
import {
  SORT_DIRECTIONS,
  type SortDirection,
} from '../../students/students.validation';
import {
  ENROLLMENT_SORT_FIELDS,
  type EnrollmentSortField,
} from '../enrollments.validation';

function OptionalPositiveInt4Field(example: number) {
  return applyDecorators(
    ApiPropertyOptional({
      type: Number,
      minimum: 1,
      maximum: MAX_POSTGRES_INT4,
      example,
    }),
    ValidateIf((_obj, value) => value !== undefined),
    IsInt(),
    Min(1),
    Max(MAX_POSTGRES_INT4),
  );
}

function OptionalHistoricalIntentField(description: string) {
  return applyDecorators(
    ApiPropertyOptional({
      type: Boolean,
      default: false,
      description,
    }),
    ValidateIf((_obj, value) => value !== undefined),
    IsBoolean(),
  );
}

export class BaseListEnrollmentsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: EnrollmentStatus })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsEnum(EnrollmentStatus)
  status?: EnrollmentStatus;

  @ApiPropertyOptional({ enum: EnrollmentType })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsEnum(EnrollmentType)
  enrollmentType?: EnrollmentType;

  @OptionalQueryPositiveInt4Field({
    example: 1,
    description: 'Filter enrollments by operating-faculty department ID.',
  })
  departmentId?: number;

  @ApiPropertyOptional({
    description:
      'Case-insensitive substring filter on official enrollment number (leading zeros preserved).',
    maxLength: 100,
    example: '00123',
  })
  @TrimOptionalQueryString()
  @ValidateIf((_obj, value) => value !== undefined)
  @IsString()
  @MaxLength(100)
  @NoControlChars()
  officialNumber?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date',
    example: '2026-01-01',
    description:
      'Filter enrollments with enrollmentDate on or after YYYY-MM-DD.',
  })
  @TrimOptionalQueryString()
  @ValidateIf((_obj, value) => value !== undefined)
  @IsString()
  @IsCalendarDate()
  enrollmentDateFrom?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date',
    example: '2026-12-31',
    description:
      'Filter enrollments with enrollmentDate on or before YYYY-MM-DD.',
  })
  @TrimOptionalQueryString()
  @ValidateIf((_obj, value) => value !== undefined)
  @IsString()
  @IsCalendarDate()
  enrollmentDateTo?: string;

  @ApiPropertyOptional({
    enum: ENROLLMENT_SORT_FIELDS,
    default: 'enrollmentDate',
  })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsIn(ENROLLMENT_SORT_FIELDS)
  sortBy?: EnrollmentSortField;

  @ApiPropertyOptional({
    enum: SORT_DIRECTIONS,
    default: 'desc',
  })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsIn(SORT_DIRECTIONS)
  sortOrder?: SortDirection;
}

export class ListStudentEnrollmentsQueryDto extends BaseListEnrollmentsQueryDto {
  @OptionalIncludeArchivedField(
    'Include enrollments when the owning student record is archived.',
  )
  includeArchivedStudent?: boolean;
}

export class ListEnrollmentsQueryDto extends BaseListEnrollmentsQueryDto {
  @OptionalQueryPositiveInt4Field({
    example: 1,
    description: 'Filter enrollments belonging to a specific student ID.',
  })
  studentId?: number;

  @OptionalIncludeArchivedField(
    'Include enrollments belonging to archived student records.',
  )
  includeArchivedStudents?: boolean;
}

export class GetEnrollmentQueryDto {
  @OptionalIncludeArchivedField(
    'Include an enrollment belonging to an archived student when explicitly requested.',
  )
  includeArchivedStudent?: boolean;
}

export class EnrollmentHistoryQueryDto extends PageQueryDto {
  @OptionalIncludeArchivedField(
    'Include history for an enrollment belonging to an archived student when explicitly requested.',
  )
  includeArchivedStudent?: boolean;
}

export class CreateEnrollmentDto {
  @ApiProperty({ enum: EnrollmentType, example: EnrollmentType.MASTER })
  @IsEnum(EnrollmentType)
  enrollmentType!: EnrollmentType;

  @PositiveInt4Field(1)
  departmentId!: number;

  @PositiveInt4Field(10)
  qualifyingQualificationId!: number;

  @ApiProperty({ maxLength: 100, example: '00123/2026' })
  @TrimString()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @NoControlChars()
  officialNumber!: string;

  @ApiProperty({ type: String, format: 'date', example: '2026-10-01' })
  @IsString()
  @IsCalendarDate()
  enrollmentDate!: string;

  @ApiPropertyOptional({
    enum: EnrollmentStatus,
    default: EnrollmentStatus.ACTIVE,
    example: EnrollmentStatus.ACTIVE,
  })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsEnum(EnrollmentStatus)
  status?: EnrollmentStatus;

  @OptionalHistoricalIntentField(
    'Must be true when registering an enrollment directly as COMPLETED or CANCELLED.',
  )
  historicalIntent?: boolean;

  @OptionalNullableCalendarDateField('2026-11-15')
  completionDate?: string | null;

  @OptionalNullableCalendarDateField('2026-11-15')
  cancellationDate?: string | null;

  @OptionalNullableTextField({
    maxLength: 500,
    example: 'Registered in error',
  })
  cancellationReason?: string | null;
}

export class UpdateEnrollmentDto {
  @PositiveInt4Field(1)
  expectedVersion!: number;

  @ApiPropertyOptional({
    enum: EnrollmentType,
    example: EnrollmentType.PROFESSIONAL,
  })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsEnum(EnrollmentType)
  enrollmentType?: EnrollmentType;

  @OptionalPositiveInt4Field(1)
  departmentId?: number;

  @OptionalPositiveInt4Field(10)
  qualifyingQualificationId?: number;

  @ApiPropertyOptional({ maxLength: 100, example: '00124/2026' })
  @ValidateIf((_obj, value) => value !== undefined)
  @TrimString()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @NoControlChars()
  officialNumber?: string;

  @ApiPropertyOptional({ type: String, format: 'date', example: '2026-10-02' })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsString()
  @IsCalendarDate()
  enrollmentDate?: string;

  @OptionalNullableCalendarDateField('2026-11-15')
  completionDate?: string | null;

  @OptionalNullableCalendarDateField('2026-11-15')
  cancellationDate?: string | null;

  @OptionalNullableTextField({
    maxLength: 500,
    example: 'Updated cancellation note',
  })
  cancellationReason?: string | null;

  @OptionalHistoricalIntentField(
    'Explicit historical correction assertion recorded in history.',
  )
  historicalIntent?: boolean;
}

export class UpdateEnrollmentStatusDto {
  @PositiveInt4Field(1)
  expectedVersion!: number;

  @ApiProperty({
    enum: EnrollmentStatus,
    example: EnrollmentStatus.COMPLETED,
  })
  @IsEnum(EnrollmentStatus)
  status!: EnrollmentStatus;

  @OptionalHistoricalIntentField(
    'Explicit historical correction assertion recorded in history.',
  )
  historicalIntent?: boolean;

  @OptionalNullableCalendarDateField('2026-11-15')
  completionDate?: string | null;

  @OptionalNullableCalendarDateField('2026-11-15')
  cancellationDate?: string | null;

  @OptionalNullableTextField({
    maxLength: 500,
    example: 'Student withdrew from program',
  })
  cancellationReason?: string | null;
}

export class UpdateEnrollmentAcademicSupervisorDto {
  @PositiveInt4Field(1)
  expectedVersion!: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: MAX_POSTGRES_INT4,
    example: 5,
    description:
      'Active INTERNAL supervisor ID to assign as academic supervisor, or null to clear.',
  })
  @ValidateIf((_obj, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(MAX_POSTGRES_INT4)
  supervisorId!: number | null;

  @OptionalHistoricalIntentField(
    'Required (true) when assigning, replacing, or clearing the academic supervisor of a COMPLETED or CANCELLED enrollment.',
  )
  historicalIntent?: boolean;
}

export class EnrollmentDto {
  @ApiProperty({ example: 1 })
  id!: number;

  @ApiProperty({ example: 1 })
  studentId!: number;

  @ApiProperty({ enum: EnrollmentType, example: EnrollmentType.MASTER })
  enrollmentType!: EnrollmentType;

  @ApiProperty({ example: 1 })
  departmentId!: number;

  @ApiProperty({ example: 10 })
  qualifyingQualificationId!: number;

  @ApiProperty({ example: '00123/2026' })
  officialNumber!: string;

  @ApiProperty({ type: String, format: 'date', example: '2026-10-01' })
  enrollmentDate!: string;

  @ApiProperty({ enum: EnrollmentStatus, example: EnrollmentStatus.ACTIVE })
  status!: EnrollmentStatus;

  @ApiProperty({
    type: String,
    format: 'date',
    nullable: true,
    example: null,
  })
  completionDate!: string | null;

  @ApiProperty({
    type: String,
    format: 'date',
    nullable: true,
    example: null,
  })
  cancellationDate!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
  })
  cancellationReason!: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: null,
  })
  academicSupervisorId!: number | null;

  @ApiProperty({ example: 1 })
  version!: number;

  @ApiProperty({ format: 'date-time', example: '2026-11-28T10:00:00.000Z' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', example: '2026-11-28T10:00:00.000Z' })
  updatedAt!: string;
}
