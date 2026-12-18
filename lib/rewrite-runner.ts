/** Process materials sequentially, with at most two provider calls in flight. */
export async function runRewritePairs<T>(sources:string[],models:string[],run:(source:string,model:string)=>Promise<T>){
 const results:PromiseSettledResult<T>[]=[];
 for(const source of sources){
  for(let i=0;i<models.length;i+=2){
   results.push(...await Promise.allSettled(models.slice(i,i+2).map(model=>run(source,model))));
  }
 }
 return results;
}
