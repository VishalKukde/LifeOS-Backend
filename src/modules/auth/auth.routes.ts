import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateBody } from '../../middleware/validate.js';
import {
  loginLimiter,
  passwordResetLimiter,
  refreshLimiter,
  signupLimiter,
} from '../../middleware/rate-limit.js';
import * as controller from './auth.controller.js';
import {
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
} from './auth.validation.js';

export const authRouter = Router();

authRouter.post('/signup', signupLimiter, validateBody(signupSchema), controller.signup);
authRouter.post('/login', loginLimiter, validateBody(loginSchema), controller.login);
authRouter.post('/refresh', refreshLimiter, controller.refresh);
authRouter.post('/logout', controller.logout);
authRouter.post('/logout-all', authenticate, controller.logoutAll);
authRouter.get('/me', authenticate, controller.me);
authRouter.post(
  '/forgot-password',
  passwordResetLimiter,
  validateBody(forgotPasswordSchema),
  controller.forgotPassword,
);
authRouter.post(
  '/reset-password',
  passwordResetLimiter,
  validateBody(resetPasswordSchema),
  controller.resetPassword,
);
