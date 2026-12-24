# 认证采用 JWT（Bearer Token），不使用 Cookie

前后端分离的 SPA 与 Egg 后端之间使用无状态 JWT 认证：登录签发令牌，前端通过 `Authorization: Bearer <token>` 携带，过期后重新登录；明确不使用 Cookie / Session。考虑过 Egg 内置的 Cookie Session（httpOnly，更不易被 XSS 窃取令牌），但出于无状态、鉴权头显式携带的考虑，并明确排除 Cookie 方案。
