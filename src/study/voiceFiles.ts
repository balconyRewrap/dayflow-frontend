import { Directory, File, Paths } from 'expo-file-system';

const prefix = 'dayflow-voice-';

export function newVoiceFile() {
  const name = `${prefix}${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
  return { name, file: new File(Paths.cache, 'Audio', `${name}.m4a`) };
}

export function discardVoiceFile(file: File) {
  try {
    if (file.exists) file.delete();
  } catch {
    // The next app start retries cleanup of interrupted recordings.
  }
}

export function purgeVoiceFiles() {
  try {
    const directory = new Directory(Paths.cache, 'Audio');
    if (!directory.exists) return;
    for (const entry of directory.list()) {
      if (entry instanceof File && /^dayflow-voice-[0-9a-f]+-[0-9a-f]+\.m4a$/.test(entry.name)) {
        discardVoiceFile(entry);
      }
    }
  } catch {
    // The OS may already have evicted the private cache.
  }
}
