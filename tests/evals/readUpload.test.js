import { describe, test, expect } from '@jest/globals';
import { readUpload } from '../../evals/utilities/toolLog.js';

const ATTACHMENTS = [{ path: '/data/corpus/member_survey_2025.md', id: 'eval-file-1' }];
const WINDOWS = [{ path: 'C:\\data\\corpus\\member_survey_2025.md', id: 'eval-file-1' }];

describe('the "read an uploaded document" check', () => {
    test('a document search counts', () => {
        expect(readUpload([{ toolName: 'mcp__sdai__search_documents', arguments: { query: 'x' } }], undefined)).toBe(true);
    });

    test('a read naming the internal upload id counts, with or without the attachments', () => {
        const log = [{ toolName: 'read_file', arguments: { path: '/tmp/s/rag/abc/eval-file-1.md' } }];
        expect(readUpload(log, undefined)).toBe(true);
        expect(readUpload(log, ATTACHMENTS)).toBe(true);
    });

    test('a read of the attachment by its absolute path counts', () => {
        expect(readUpload([{ toolName: 'Read', arguments: { file_path: '/data/corpus/member_survey_2025.md' } }], ATTACHMENTS)).toBe(true);
        expect(readUpload([{ toolName: 'read_file', arguments: { path: 'C:\\data\\corpus\\member_survey_2025.md' } }], WINDOWS)).toBe(true);
    });

    test('a read of the attachment by its file name counts', () => {
        expect(readUpload([{ toolName: 'client_read_file', arguments: { name: 'member_survey_2025.md' } }], ATTACHMENTS)).toBe(true);
        expect(readUpload([{ toolName: 'read_file', arguments: { name: 'member_survey_2025.md' } }], WINDOWS)).toBe(true);
    });

    test('reading some other file does not count, nor does naming the attachment in a non-read tool', () => {
        expect(readUpload([{ toolName: 'read_file', arguments: { path: '/data/corpus/other.md' } }], ATTACHMENTS)).toBe(false);
        expect(readUpload([{ toolName: 'write_file', arguments: { path: '/data/corpus/member_survey_2025.md' } }], ATTACHMENTS)).toBe(false);
        // Without the attachments (results recorded before they were), only the internal id counts.
        expect(readUpload([{ toolName: 'read_file', arguments: { path: '/data/corpus/member_survey_2025.md' } }], undefined)).toBe(false);
    });
});
