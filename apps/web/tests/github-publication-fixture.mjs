export const review = () => ({ schema:'imbra.github-publication/1',id:'11111111-1111-4111-8111-111111111111',repository:'fixture/preview',branch:'research/trace-reader',base:'main',
  head:'a'.repeat(40),expectedBase:'b'.repeat(40),expectedBranch:null,title:'Add trace reader validation',body:'Test malformed seismic trace headers.\nKeep the existing reader behavior.',
  paths:['README.md'],patch:'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+reviewed\n',createdAt:new Date().toISOString(),state:'prepared' });
export const connection={schema:'imbra.github-connection/1',repository:'fixture/preview',url:'https://github.com/fixture/preview',private:true,defaultBranch:'main',commit:'b'.repeat(40),canPush:true,archived:false,sizeKiB:24,importedAt:'2026-10-27T00:00:00Z'};
export const status=()=>({schema_version:'imbra.code-projects/1',schema:'imbra.github-status/1',connection,remote:{...connection},remoteChanged:false,comparison:{head:'a'.repeat(40),paths:review().paths,patch:review().patch,truncated:false},publication:'local-only',publications:[]});
export const envelope=review=>({schema_version:'imbra.code-projects/1',review});
export const published=review=>({...review,state:'published',pullRequest:{number:7,url:'https://github.com/fixture/preview/pull/7',head:review.head,base:review.base,draft:true}});
