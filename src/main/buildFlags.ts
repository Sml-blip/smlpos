declare const __SML_TEST_BUILD__: boolean
export const TEST_BUILD = typeof __SML_TEST_BUILD__ !== 'undefined' && __SML_TEST_BUILD__

declare const __SML_TEAM_LOCKED__: boolean
export const TEAM_LOCKED = typeof __SML_TEAM_LOCKED__ !== 'undefined' && __SML_TEAM_LOCKED__
export const UPLOAD_LOCKED = TEST_BUILD || TEAM_LOCKED
