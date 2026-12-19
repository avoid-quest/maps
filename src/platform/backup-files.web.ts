export class FileTooLarge extends Error {}

/** The browser preview downloads the copy. */
export async function saveTextFile(name: string, text: string): Promise<boolean> {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url; link.download = name;
  link.click();
  URL.revokeObjectURL(url);
  return true;
}

export function pickTextFile(maximumBytes: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'application/json,.json';
    input.oncancel = () => resolve(null);
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) resolve(null);
      else if (file.size > maximumBytes) reject(new FileTooLarge());
      else file.text().then(resolve, reject);
    };
    input.click();
  });
}
