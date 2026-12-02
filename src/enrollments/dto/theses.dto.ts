import { applyDecorators } from '@nestjs/common';
import {
  ApiProperty,
  ApiPropertyOptional,
  IntersectionType,
  PartialType,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsObject,
  IsString,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../common/http/page-query.dto';
import { SupervisorRole } from '../../generated/prisma/client';
import {
  IsCalendarDate,
  NoControlChars,
  OptionalIncludeArchivedField,
  PositiveInt4Field,
  TrimString,
} from '../../students/dto/dto-decorators';
import { THESIS_TITLE_MAX_LENGTH } from '../thesis-title';

export class ThesisTeamMemberDto {
  @PositiveInt4Field(1)
  supervisorId!: number;

  @ApiProperty({ enum: SupervisorRole })
  @IsEnum(SupervisorRole)
  role!: SupervisorRole;
}

function ThesisTitleField(example: string) {
  return applyDecorators(
    ApiProperty({ maxLength: THESIS_TITLE_MAX_LENGTH, example }),
    TrimString(),
    IsString(),
    IsNotEmpty(),
    NoControlChars(),
    MaxLength(THESIS_TITLE_MAX_LENGTH),
  );
}

class ThesisDetailsDto {
  @ThesisTitleField('عنوان الرسالة')
  titleAr!: string;

  @ThesisTitleField('Thesis title')
  titleEn!: string;

  @ApiProperty({
    format: 'date',
    description:
      'Between the enrollment date and today (Africa/Cairo), and no later than the enrollment end.',
  })
  @IsCalendarDate()
  registrationDate!: string;
}

function TeamField() {
  return applyDecorators(
    ApiProperty({
      type: [ThesisTeamMemberDto],
      minItems: 1,
      maxItems: 4,
      description:
        'Complete team: exactly one internal professor or associate professor as MAIN. Maximum 3 members for MASTER or 4 for PHD. New appointments require active supervisors; external co-supervisors also require approval.',
    }),
    IsArray(),
    ArrayMinSize(1),
    ArrayMaxSize(4),
    IsObject({ each: true }),
    ValidateNested({ each: true }),
    Type(() => ThesisTeamMemberDto),
  );
}

class HistoricalThesisCommandDto {
  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      'Required for ended enrollments and corrections to withdrawn theses. Asserts historical entry or correction, not a genuinely new registration or appointment.',
  })
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  historicalIntent?: boolean;
}

export class VersionedThesisCommandDto extends HistoricalThesisCommandDto {
  @PositiveInt4Field(1)
  expectedVersion!: number;
}

export class RegisterThesisDto extends IntersectionType(
  ThesisDetailsDto,
  HistoricalThesisCommandDto,
) {
  @TeamField()
  team!: ThesisTeamMemberDto[];
}

export class CorrectThesisDto extends IntersectionType(
  PartialType(ThesisDetailsDto, { skipNullProperties: false }),
  VersionedThesisCommandDto,
) {}

export class ReplaceThesisTeamDto extends VersionedThesisCommandDto {
  @TeamField()
  team!: ThesisTeamMemberDto[];
}

export class ThesisDto extends ThesisDetailsDto {
  @ApiProperty() id!: number;
  @ApiProperty() enrollmentId!: number;
  @ApiProperty({ type: [ThesisTeamMemberDto] }) team!: ThesisTeamMemberDto[];
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  withdrawnAt!: string | null;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class GetThesisQueryDto {
  @OptionalIncludeArchivedField('Include the thesis of an archived student.')
  includeArchivedStudent?: boolean;
}

export class ThesisHistoryQueryDto extends IntersectionType(
  GetThesisQueryDto,
  PageQueryDto,
) {}
export class EnrollmentThesesQueryDto extends ThesisHistoryQueryDto {
  @OptionalIncludeArchivedField(
    'Also list withdrawn theses. Results are ordered by descending thesis ID.',
  )
  includeWithdrawn?: boolean;
}
