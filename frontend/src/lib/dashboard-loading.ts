/** Retry only an interrupted read, never authentication failures or writes. */
export async function readDashboard<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (
      !(error instanceof TypeError) ||
      !/^(Failed to fetch|NetworkError when attempting to fetch resource\.?|Load failed)$/.test(error.message)
    ) {
      throw error;
    }
    // One immediate retry also works during SSR, without a browser timer.
    return read();
  }
}