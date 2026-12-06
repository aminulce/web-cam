/** Thrown for malformed geometry input or when the engine cannot produce a safe result. */
export class GeometryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GeometryError';
  }
}
