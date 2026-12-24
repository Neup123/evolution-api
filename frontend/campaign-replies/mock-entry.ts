import { createMockApi } from './api';
import { mountReplyBoard } from './board';

const root = document.getElementById('board');
if (!root) throw new Error('Missing reply board root');
mountReplyBoard(root, createMockApi());
