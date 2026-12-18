// Volcengine 20000003 means no speech was detected, not a transport failure.
export function asrTranscript(result:{ok:boolean;statusCode:string|null;text:string|undefined;detail:string}) {
  if(result.ok && result.statusCode==='20000003') return '';
  const text=result.text?.trim();
  if(!result.ok || (result.statusCode && result.statusCode!=='20000000') || !text) {
    throw new Error(`ASR_REQUEST_FAILED:${result.detail}`);
  }
  return text;
}
