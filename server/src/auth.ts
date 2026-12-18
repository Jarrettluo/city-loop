import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { config } from './config.js'

export interface JwtPayload {
  sub: string
  username: string
}

export function hashPassword(pw: string): string {
  return bcrypt.hashSync(pw, 10)
}

export function verifyPassword(pw: string, hash: string): boolean {
  return bcrypt.compareSync(pw, hash)
}

export function signToken(payload: JwtPayload): string {
  return jwt.sign(payload, config.jwtSecret, { expiresIn: config.jwtExpiresIn as any })
}

export function verifyToken(token: string): JwtPayload | null {
  try {
    return jwt.verify(token, config.jwtSecret) as JwtPayload
  } catch {
    return null
  }
}

/** 从 Authorization: Bearer <token> 解析用户；无 token 返回 null */
export function userFromRequest(req: any): JwtPayload | null {
  const h: string | undefined = req.headers?.authorization
  if (!h?.startsWith('Bearer ')) return null
  return verifyToken(h.slice(7))
}