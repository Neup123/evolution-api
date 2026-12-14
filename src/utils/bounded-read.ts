export async function boundedRead<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  deadlineMessage: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const controller = new AbortController();
  try {
    return await Promise.race([
      Promise.resolve().then(() => operation(controller.signal)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(deadlineMessage);
          reject(error);
          controller.abort(error);
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}
