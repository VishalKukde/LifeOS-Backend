import { PlatformSettings } from './settings.model.js';

export interface PublicSettings {
  signupEnabled: boolean;
}

export async function getSettings(): Promise<PublicSettings> {
  const doc = await PlatformSettings.findOne({ key: 'platform' }).lean();
  return { signupEnabled: doc?.signupEnabled ?? true };
}

export async function updateSettings(patch: Partial<PublicSettings>): Promise<PublicSettings> {
  await PlatformSettings.updateOne({ key: 'platform' }, { $set: patch }, { upsert: true });
  return getSettings();
}
