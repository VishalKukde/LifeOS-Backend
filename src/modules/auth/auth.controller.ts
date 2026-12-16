import type { Request, RequestHandler } from 'express';
import '../../common/auth-context.js';
import { sendSuccess } from '../../common/response.js';
import { unauthorized } from '../../common/errors.js';
import { toPublicUser } from '../users/user.service.js';
import * as authService from './auth.service.js';
import { REFRESH_COOKIE, clearAuthCookies, setAuthCookies } from './auth.cookies.js';

const meta = (req: Request) => ({ userAgent: req.get('user-agent'), ip: req.ip });

// Tokens are delivered only as HttpOnly cookies, never in the response body.
export const signup: RequestHandler = async (req, res) => {
  const result = await authService.signup(req.body, meta(req));
  setAuthCookies(res, result.accessToken, result.refreshToken);
  sendSuccess(res, { user: result.user }, 'Account created', 201);
};

export const login: RequestHandler = async (req, res) => {
  const result = await authService.login(req.body, meta(req));
  setAuthCookies(res, result.accessToken, result.refreshToken);
  sendSuccess(res, { user: result.user }, 'Logged in');
};

export const refresh: RequestHandler = async (req, res) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (typeof token !== 'string' || !token) throw unauthorized('Session expired', 'INVALID_REFRESH_TOKEN');
  try {
    const result = await authService.refresh(token);
    setAuthCookies(res, result.accessToken, result.refreshToken);
    sendSuccess(res, { user: result.user }, 'Session refreshed');
  } catch (err) {
    clearAuthCookies(res);
    throw err;
  }
};

export const logout: RequestHandler = async (req, res) => {
  await authService.logout(req.cookies?.[REFRESH_COOKIE]);
  clearAuthCookies(res);
  sendSuccess(res, null, 'Logged out');
};

export const logoutAll: RequestHandler = async (req, res) => {
  await authService.logoutAll(req.auth!.user);
  clearAuthCookies(res);
  sendSuccess(res, null, 'Logged out of all sessions');
};

export const me: RequestHandler = (req, res) => {
  const { user, permissions } = req.auth!;
  sendSuccess(res, { user: toPublicUser(user, permissions) });
};

export const forgotPassword: RequestHandler = async (req, res) => {
  await authService.forgotPassword(req.body.email);
  sendSuccess(res, null, 'If an account exists for that email, a reset link has been sent');
};

export const resetPassword: RequestHandler = async (req, res) => {
  await authService.resetPassword(req.body.token, req.body.password);
  clearAuthCookies(res);
  sendSuccess(res, null, 'Password updated. Please log in.');
};
