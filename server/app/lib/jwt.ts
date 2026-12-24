import jwt from 'jsonwebtoken';

export interface JwtConfig {
  secret: string;
  expiresInSeconds: number;
  issuer: string;
}

export interface AccessTokenPayload {
  /** 用户 ID（字符串形式） */
  sub: string;
  username: string;
}

export function signAccessToken(payload: AccessTokenPayload, config: JwtConfig): string {
  return jwt.sign(payload, config.secret, {
    algorithm: 'HS256',
    expiresIn: config.expiresInSeconds,
    issuer: config.issuer,
  });
}

/**
 * 校验令牌签名、有效期与签发者；任何问题均抛出 jsonwebtoken 的错误
 * （TokenExpiredError / JsonWebTokenError 等）。
 */
export function verifyAccessToken(token: string, config: JwtConfig): AccessTokenPayload {
  const decoded = jwt.verify(token, config.secret, {
    algorithms: ['HS256'],
    issuer: config.issuer,
  });
  if (typeof decoded === 'string' || typeof decoded.sub !== 'string') {
    throw new jwt.JsonWebTokenError('invalid token payload');
  }
  return { sub: decoded.sub, username: String(decoded.username ?? '') };
}
