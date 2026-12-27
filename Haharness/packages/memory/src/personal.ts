export interface Reference {
  updated?: number;
  thread: string;
  message: string;
}

export const categories = {
  nickname: '称呼', identity: '个人背景', preference: '长期偏好', project: '项目资料', other: '其他',
};
export type Category = keyof typeof categories;
export type Usage = 'base' | 'lookup';
export const suggestedUsage = (category: Category): Usage =>
  category === 'project' || category === 'other' ? 'lookup' : 'base';

export interface Note {
  category: Category;
  usage: Usage;
  id: string;
  kind: 'about' | 'saved';
  text: string;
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
  notes: Note[];
}

export type Mutation =
  | { type: 'options'; key: 'enabled' | 'learn' | 'history'; value: boolean }
  | { type: 'personalize'; about: string; instructions: string }
  | { type: 'save'; text: string; id?: string; category?: Category; usage?: Usage }
  | { type: 'delete'; id: string }
  | { type: 'clear' };
