export const retiredPath: RegExp;
export const appendixPath: RegExp;
export const shortLayoutPath: RegExp;
export const seasonDocumentPath: RegExp;
export function isRetiredPath(path: string): boolean;
export function isDocumentRequest(method: string, accept: string): boolean;
export function isAppNavigationPath(path: string): boolean;
export function isSpaNavigation(path: string, method?: string, accept?: string): boolean;
export function retiredDocumentResponse(path: string, method: string, accept: string): Response | null;
