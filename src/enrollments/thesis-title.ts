import {
  hasControlCharacters,
  validationError,
} from '../students/students.validation';

export const THESIS_TITLE_MAX_LENGTH = 500;

export function validateThesisTitle(
  value: string,
  field: 'titleAr' | 'titleEn',
) {
  if (typeof value !== 'string') {
    throw validationError(field, `${field} must be a string`);
  }
  const title = value.trim();
  if (
    !title ||
    [...title].length > THESIS_TITLE_MAX_LENGTH ||
    hasControlCharacters(title)
  ) {
    throw validationError(
      field,
      `${field} must contain 1–${THESIS_TITLE_MAX_LENGTH} printable characters`,
    );
  }
  return title;
}
