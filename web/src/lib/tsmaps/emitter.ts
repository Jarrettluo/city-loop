// Minimal Evented replacement for ts-maps' internal Evented class,
// so the vendored game code does not depend on the whole map engine.
type Handler = (event: any) => void

export class Evented {
  private _handlers: Map<string, Handler[]> = new Map()

  on(type: string, fn: Handler): this {
    const list = this._handlers.get(type) ?? []
    list.push(fn)
    this._handlers.set(type, list)
    return this
  }

  off(type: string, fn?: Handler): this {
    if (!fn) {
      this._handlers.delete(type)
      return this
    }
    const list = this._handlers.get(type) ?? []
    this._handlers.set(type, list.filter(h => h !== fn))
    return this
  }

  fire(type: string, data?: any): this {
    for (const fn of this._handlers.get(type) ?? []) fn(data)
    return this
  }
}
