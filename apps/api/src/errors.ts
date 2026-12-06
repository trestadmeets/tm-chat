export class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly details?: unknown) {
    super(message);
  }
}
export const badRequest = (message: string, details?: unknown) => new HttpError(400, 'ogiltig_indata', message, details);
export const unauthorized = (message = 'Du måste logga in') => new HttpError(401, 'ej_inloggad', message);
export const forbidden = (message = 'Du saknar behörighet för detta') => new HttpError(403, 'atkomst_nekad', message);
export const notFound = (message = 'Hittades inte') => new HttpError(404, 'hittades_inte', message);
export const conflict = (message: string) => new HttpError(409, 'konflikt', message);
