export type HacoreErrorCode =
  | 'ALREADY_REGISTERED'
  | 'NOT_REGISTERED'
  | 'CONTRACT_MISMATCH'
  | 'CIRCULAR_CALL'
  | 'LOAD_FAILED';

/** 内核错误附带契约路径。能力执行过程中抛出的业务错误保持原样。 */
export class HacoreError extends Error {
  override readonly name = 'HacoreError';

  constructor(
    readonly code: HacoreErrorCode,
    readonly path: readonly string[],
    options?: ErrorOptions,
  ) {
    super(`${code}: ${path.join(' -> ')}`, options);
  }
}
