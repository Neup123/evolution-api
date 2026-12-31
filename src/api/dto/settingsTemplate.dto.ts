import type { OutreachWarmup } from '../../utils/outreach-warmup';
import { AutomationSafetySettings, MistakesGeneratorSettings } from './settings.dto';

export type TemplateSettings = {
  campaigns?: {
    allowed: boolean;
    region: string;
    languages: string[];
    dailyCap?: number;
    optOutPausePercent?: number;
    warmup?: OutreachWarmup;
  };
  localReadTtlSeconds?: number | null;
  localReadTtlOverrides?: Record<string, number> | null;
  automationSafety?: AutomationSafetySettings | null;
  mistakesGenerator?: MistakesGeneratorSettings | null;
};

export class SettingsTemplateCreateDto {
  name: string;
  settings: TemplateSettings;
}
export class SettingsTemplateEditDto {
  templateId: string;
  name?: string;
  settings?: TemplateSettings;
}
export class SettingsTemplateDuplicateDto {
  templateId: string;
  name: string;
}
export class SettingsTemplateDeleteDto {
  templateId: string;
}
export class SettingsTemplateAssignDto {
  templateId: string;
  scope: 'instance' | 'group' | 'contact';
  target?: string;
}
export class SettingsTemplateUnassignDto {
  scope: 'instance' | 'group' | 'contact';
  target?: string;
}
