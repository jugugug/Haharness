export interface Turn {
  question: string;
  answer: string;
  status: 'generating' | 'complete' | 'stopped' | 'error';
  error?: string;
}

export interface Thread {
  id: string;
  title: string;
  updated: number;
  turns: Turn[];
}

export interface Desktop {
  list(): Promise<Thread[]>;
  ask(id: string, question: string): Promise<Turn>;
  stop(id: string): Promise<void>;
  rename(id: string, title: string): Promise<void>;
  remove(id: string): Promise<void>;
  onDelta(listener: (id: string, text: string) => void): () => void;
}
