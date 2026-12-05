import { Directory, File } from 'expo-file-system';

import { purgeVoiceFiles } from '../src/study/voiceFiles';

jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' },
  File: class {
    exists = true;
    delete = jest.fn();
    readonly name: string;
    constructor(name: string) { this.name = name; }
  },
  Directory: class {
    exists = true;
    list() { return []; }
  },
}));

it('retries removal of interrupted assistant recordings after restart without deleting other files', () => {
  const interrupted = new File('dayflow-voice-17fa-8b.m4a');
  const unrelated = new File('calendar-export.m4a');
  const unrelatedDirectory = new Directory('dayflow-voice-17fa-8c.m4a');
  const list = jest.spyOn(Directory.prototype, 'list').mockReturnValue([interrupted, unrelated, unrelatedDirectory]);
  jest.mocked(interrupted.delete).mockImplementationOnce(() => { throw new Error('Cache unavailable'); });

  purgeVoiceFiles();
  purgeVoiceFiles();
  expect(interrupted.delete).toHaveBeenCalledTimes(2);
  expect(unrelated.delete).not.toHaveBeenCalled();
  list.mockRestore();
});
