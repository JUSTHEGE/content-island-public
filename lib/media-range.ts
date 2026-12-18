/** Parse a single byte range, including suffix reads used by video players. */
export function parsedRange(value:string|null,size:number):null|'invalid'|{start:number;end:number}{
 if(!value)return null;
 const match=/^bytes=(\d*)-(\d*)$/.exec(value);
 if(!match||(!match[1]&&!match[2])||size<=0)return 'invalid';
 const first=Number(match[1]),last=Number(match[2]);
 if(!Number.isSafeInteger(first)||!Number.isSafeInteger(last))return 'invalid';
 const start=match[1]?first:Math.max(0,size-last);
 const end=match[1]&&match[2]?Math.min(last,size-1):size-1;
 if(start>=size||start>end)return 'invalid';
 return {start,end};
}
