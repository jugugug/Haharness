export const ABOUT_PROFILE_ID = 'about:profile';

export interface Reference {
  updated?: number;
  thread: string;
  message: string;
  revision?: string;
}

export type Section = 'about' | 'memory';

export const categories = {
  nickname: '称呼',
  identity: '个人背景',
  preference: '长期偏好',
  project: '项目资料',
  other: '其他',
} as const;
export type Category = keyof typeof categories;

export const memoryCategories: readonly Category[] = ['project', 'other'];

export const suggestedSection = (category: Category): Section =>
  category === 'nickname' || category === 'identity' || category === 'preference' ? 'about' : 'memory';

export interface Note {
  id: string;
  section: Section;
  category: Category;
  text: string;
  /** 可选：辅助本地追溯的简短用户原话（省略时仅由 source 关联来源） */
  evidence?: string;
  origin: 'manual' | 'explicit' | 'learned';
  source?: Reference;
  updated: number;
}

export interface Preferences {
  enabled: boolean;
  learn: boolean;
  history: boolean;
  instructions: string;
}

export interface NotebookState extends Preferences {
  revision: string;
  schemaVersion: number;
  /** 「关于你」完整用户简介全文（无内容时为空字符串） */
  about: string;
  /** 「关于你」最后更新时间（无内容时为 0） */
  aboutUpdated: number;
  /** 用户是否手动编辑过当前简介（仅用于保护用户修改，不锁定 AI 继续维护其他信息） */
  aboutEditedByUser?: boolean;
  /** 按需记忆条目（旧版 section='about' 已迁移至 about 简介） */
  notes: Note[];
}

export type ClearScope = 'all' | 'about' | 'memory';

export interface MemoryWriteConfirmation {
  action: 'update_about' | 'save' | 'update';
  revision: string;
  before?: string;
  after: string;
  category?: Category;
  note?: string;
  updated?: number;
}

export type Mutation =
  | { type: 'options'; key: 'enabled' | 'learn' | 'history'; value: boolean }
  | { type: 'instructions'; instructions: string }
  | { type: 'about'; about: string }
  | { type: 'personalize'; about?: string; instructions: string }
  | { type: 'save'; text: string; id?: string; section?: Section; category?: Category }
  | { type: 'delete'; id: string }
  | { type: 'clear'; scope?: ClearScope };
