// No real media provider, login state or credentials are distributed.
export async function callModel(...args: unknown[]): Promise<never> {
  throw new Error('Video provider disabled in the public edition');
}
export async function settings(...args: unknown[]): Promise<never> {
  throw new Error('Video settings are internal to the deployment');
}
