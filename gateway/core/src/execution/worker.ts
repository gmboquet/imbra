export const WORKER = String.raw`
import os, sys, json, pathlib, subprocess, base64, glob, re, signal, selectors, time, itertools, resource, shutil, hashlib, threading, uuid
jobs={}
def terminated(signum,frame): raise SystemExit(128+signum)
signal.signal(signal.SIGTERM,terminated)
class Job:
    def __init__(self,root,command,timeout):
        self.id=uuid.uuid4().hex; self.command=command; self.root=root
        self.directory=root/'.imbra-control'/'jobs'; self.directory.mkdir(parents=True,exist_ok=True)
        self.output=b''; self.total=0; self.lock=threading.RLock(); self.state='running'; self.code=None
        self.started=time.time(); self.timeout=timeout
        self.p=subprocess.Popen(['/bin/bash','+h','-o','pipefail','-c',command],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,start_new_session=True)
        os.set_blocking(self.p.stdin.fileno(),False)
        self.reader=threading.Thread(target=self.pump,daemon=True); self.reader.start()
        self.timer=threading.Timer(timeout,lambda:self.stop('timed_out')); self.timer.daemon=True; self.timer.start()
        self.save()
    def pump(self):
        while True:
            data=os.read(self.p.stdout.fileno(),8192)
            if not data: break
            with self.lock: self.output=(self.output+data)[-65536:]; self.total+=len(data)
        code=self.p.wait()
        with self.lock:
            self.code=code
            if self.state=='running': self.state='exited'
        self.save()
    def stop(self,state='cancelled'):
        with self.lock:
            if self.state=='running': self.state=state
        try: os.killpg(self.p.pid,signal.SIGKILL)
        except ProcessLookupError: pass
        self.p.wait(); self.reader.join(timeout=2); self.code=self.p.returncode
        self.save()
    def save(self):
        with self.lock:
            value={'job_id':self.id,'command':self.command,'state':self.state,'exit_code':self.code,'started':self.started,'timeout_seconds':self.timeout,'total_bytes':self.total}
            (self.directory/(self.id+'.json')).write_text(json.dumps(value))
            (self.directory/(self.id+'.log')).write_bytes(self.output)
        return value
    def poll(self,cursor,wait):
        self.reader.join(timeout=wait/1000) if self.state=='running' else None
        value=self.save()
        with self.lock:
            first=self.total-len(self.output); start=max(first,min(cursor,self.total)); data=self.output[start-first:start-first+12000]
            value.update(output=data.decode('utf8','replace'),next_cursor=start+len(data),output_lost=cursor<first)
        return value

def job_tool(root,tool,a,maximum):
    directory=root/'.imbra-control'/'jobs'; directory.mkdir(parents=True,exist_ok=True)
    if tool=='start_job':
        command=a.get('command'); seconds=a.get('timeout_seconds',maximum)
        if not isinstance(command,str) or not command.strip() or len(command)>20000: raise ValueError('Provide a bounded shell command')
        if not isinstance(seconds,(int,float)) or isinstance(seconds,bool) or seconds<1 or seconds>maximum: raise ValueError('Job timeout exceeds the admitted profile')
        if sum(j.state=='running' for j in jobs.values())>=8: raise ValueError('At most eight live jobs per workspace')
        j=Job(root,command,seconds); jobs[j.id]=j
        return j.poll(0,min(1000,int(a.get('wait_ms',1000))))
    if tool=='list_jobs':
        records=[]
        for path in sorted(directory.glob('*.json'))[-100:]:
            value=json.loads(path.read_text()); j=jobs.get(value['job_id'])
            if j: value=j.save()
            elif value['state']=='running': value['state']='interrupted'; path.write_text(json.dumps(value))
            records.append(value)
        return {'output':json.dumps(records)}
    identity=a.get('job_id','')
    if not isinstance(identity,str) or not re.fullmatch('[a-f0-9]{32}',identity): raise ValueError('Invalid job identity')
    j=jobs.get(identity)
    if j and j.root!=root: raise ValueError('Job belongs to another workspace')
    cursor=a.get('cursor',0); wait=a.get('wait_ms',0)
    if not isinstance(cursor,int) or cursor<0 or not isinstance(wait,int) or wait<0 or wait>10000: raise ValueError('Invalid cursor or wait; wait_ms must be 0–10000')
    if not j:
        value=json.loads((directory/(identity+'.json')).read_text())
        if value['state']=='running': value['state']='interrupted'; (directory/(identity+'.json')).write_text(json.dumps(value))
        if tool!='poll_job': raise ValueError('This job is no longer live; inspect its retained output or start a new command')
        data=(directory/(identity+'.log')).read_bytes(); first=value['total_bytes']-len(data); start=max(first,min(cursor,value['total_bytes'])); data=data[start-first:start-first+12000]
        value.update(output=data.decode('utf8','replace'),next_cursor=start+len(data),output_lost=cursor<first)
        return value
    if tool=='stop_job': j.stop()
    elif tool=='send_job_input':
        data=a.get('text','')
        if not isinstance(data,str) or len(data.encode())>8000 or j.state!='running': raise ValueError('Job input must be at most 8000 bytes and the job must be running')
        if a.get('eof'): j.p.stdin.close()
        elif data:
            sent=os.write(j.p.stdin.fileno(),data.encode())
            if sent!=len(data.encode()): return {'output':'Input partially sent','bytes_sent':sent,'isError':True}
    return j.poll(cursor,wait)

def execute(r):
    root=pathlib.Path(r['workspace']).resolve()
    if r['tool']=='dispose':
        shutil.rmtree(root,ignore_errors=True); print(json.dumps({'output':'disposed'})); sys.exit(0)
    root.mkdir(parents=True,exist_ok=True)
    resource.setrlimit(resource.RLIMIT_FSIZE,(16*1024*1024,16*1024*1024))
    os.chdir(root)
    outputs=root/'outputs'; outputs.mkdir(exist_ok=True)
    temporary=root/'.imbra-control'/'tmp'; temporary.mkdir(parents=True,exist_ok=True)
    home=root/'.imbra-control'/'home'; home.mkdir(parents=True,exist_ok=True)
    cache=root/'.imbra-control'/'cache'; cache.mkdir(parents=True,exist_ok=True)
    os.environ.update(HOME=str(home), XDG_CACHE_HOME=str(cache), PIP_CACHE_DIR=str(cache/'pip'), TMPDIR=str(temporary), OUTPUT_DIR=str(outputs), PYTHONDONTWRITEBYTECODE='1')
    if (root/'.imbra-control'/'git-project').is_file(): os.environ['PYTHONPYCACHEPREFIX']=str(temporary/'pycache')
    binaries=root/'.imbra-control'/'bin'; binaries.mkdir(parents=True,exist_ok=True)
    for name in ('python','python3'):
        alias=binaries/name
        if not alias.exists(): alias.symlink_to(sys.executable)
    os.environ['PATH']=str(root/'.venv'/'bin')+':'+str(binaries)+':'+str(pathlib.Path(sys.executable).parent)+':/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin'
    os.environ.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL='/dev/null', GIT_TERMINAL_PROMPT='0')
    # pip's native truststore requires access to the host keychain. Use its bundled
    # public CA roots instead; TLS verification remains enabled inside the boundary.
    if sys.platform=='darwin': os.environ['PIP_USE_DEPRECATED']='legacy-certs'
    def path(value,write=False):
        p=(root/str(value)).resolve()
        if not p.is_relative_to(root): raise ValueError('Path is outside this question workspace')
        if write and p.is_relative_to(root/'inputs'): raise ValueError('Inputs are read-only; copy into the workspace first')
        return p
    def workspace_path(value):
        if not isinstance(value,str) or len(value)>500 or '\\' in value or '\x00' in value or any(x in ('','.','..') for x in value.split('/')) or value.split('/')[0] in ('inputs','.git','.imbra-control'): raise ValueError('Invalid workspace delta path')
        p=root/value
        for parent in [p,*p.parents]:
            if parent==root: break
            if parent.is_symlink(): raise ValueError('Workspace deltas cannot follow symlinks')
        return path(value,True)
    def manifest():
        found={}; files=[]
        for folder,dirs,names in os.walk(root,followlinks=False):
            dirs[:]=sorted(d for d in dirs if d not in ('.git','node_modules','.venv','__pycache__','inputs','.imbra-control') and not (pathlib.Path(folder)/d).is_symlink())
            for name in sorted(names):
                p=pathlib.Path(folder)/name
                if name in ('.driver.py','.snippet.py','.python-state') or p.is_symlink() or not p.is_file(): continue
                rel=str(p.relative_to(root))
                if len(files)>=20000: raise ValueError('Workspace manifest exceeds 20000 files')
                files.append((rel,p))
        ignored=set()
        if files and (root/'.imbra-control'/'git-project').is_file():
            # Git ignores only untracked paths by default. A newly ignored tracked file
            # remains part of the project, including its modifications/deletion.
            checked=subprocess.run(['git','-c','core.fsmonitor=false','check-ignore','--stdin','-z'],input=b''.join(rel.encode()+b'\0' for rel,_ in files),stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=r['timeout'])
            if checked.returncode not in (0,1): raise ValueError('Could not read project ignore rules')
            ignored={v.decode() for v in checked.stdout.split(b'\0') if v}
        for rel,p in files:
                if rel in ignored: continue
                with p.open('rb') as f:
                    h=hashlib.sha256()
                    while True:
                        chunk=f.read(1024*1024)
                        if not chunk: break
                        h.update(chunk)
                found[rel]={'path':rel,'hash':h.hexdigest(),'mode':493 if p.stat().st_mode&0o111 else 420}
        return found
    for item in r.get('inputs',[]):
        p=path('inputs/'+item['name']); p.parent.mkdir(exist_ok=True)
        if not p.exists(): p.write_bytes(base64.b64decode(item['base64'],validate=True)); p.chmod(0o444)
    before={str(p):p.stat().st_mtime_ns for p in outputs.rglob('*') if p.is_file() and not p.is_symlink()}
    tool=r['tool']; a=r.get('input',{}); result={'output':''}
    def run(argv):
        p=subprocess.Popen(argv,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,start_new_session=True)
        out=b''; timed_out=False; deadline=time.monotonic()+r['timeout']; selector=selectors.DefaultSelector(); selector.register(p.stdout,selectors.EVENT_READ)
        try:
            while True:
                if time.monotonic()>deadline: raise TimeoutError('Execution timed out')
                if selector.select(0.1):
                    data=os.read(p.stdout.fileno(),65536)
                    if not data: break
                    out=(out+data)[-60000:]
            p.wait(timeout=max(0.1,deadline-time.monotonic()))
        except (TimeoutError,subprocess.TimeoutExpired):
            timed_out=True
        finally:
            selector.close()
            try: os.killpg(p.pid,signal.SIGKILL)
            except ProcessLookupError: pass
            p.wait(); p.stdout.close()
        output=out[-60000:].decode('utf8','replace')
        if timed_out: return {'output':'Execution timed out after '+str(r['timeout'])+' seconds. Partial output before termination:\n'+(output or '(no output observed before timeout)'),'isError':True}
        return {'output':output or '(no output)','isError':p.returncode!=0}
    try:
        if tool=='probe': result={'output':'ready','protocol':'imbra.execution/1','workspaceDeltas':1,'terminalJobs':1,'workspace':str(root)}
        elif tool=='git_seed':
            if (root/'.git').exists() and not a.get('refresh'): raise ValueError('Git seed requires an empty repository boundary')
            if not re.fullmatch(r'[a-f0-9]{40}',a.get('commit','')) or not re.fullmatch(r'refs/heads/forks/[a-f0-9-]{36}',a.get('ref','')): raise ValueError('Invalid Git seed identity')
            data=base64.b64decode(a['base64'],validate=True)
            if len(data)>8*1024*1024: raise ValueError('Git seed exceeds 8 MiB')
            control=root/'.imbra-control'; control.mkdir(exist_ok=True); bundle=control/'seed.bundle'; bundle.write_bytes(data)
            def git(args):
                value=run(['git','-c','core.hooksPath=/dev/null','-c','protocol.file.allow=always',*args])
                if value.get('isError'): raise ValueError(value['output'])
                return value['output'].strip()
            git(['init','--initial-branch=main','.'])
            git(['fetch','--no-tags',str(bundle),a['ref']+':refs/remotes/seed/base'])
            git(['update-ref','refs/heads/main',a['commit']])
            if git(['rev-parse','HEAD'])!=a['commit']: raise ValueError('Git seed commit mismatch')
            git(['read-tree',a['commit']]); git(['config','core.hooksPath','/dev/null']); git(['config','commit.gpgSign','false'])
            git(['config','user.name','Workspace Contributor']); git(['config','user.email','workspace@localhost'])
            with (root/'.git'/'info'/'exclude').open('a') as excluded: excluded.write('\n/.imbra-control/\n/inputs/\n')
            (control/'git-project').write_text(a['commit'])
            bundle.unlink(); result={'output':'Git baseline '+a['commit']}
        elif tool=='snapshot':
            current=manifest(); prior={f['path']:f for f in a.get('since',[])}; changes=[]; total=0
            for rel in ([] if a.get('manifestOnly') else sorted(set(current)|set(prior))):
                if current.get(rel)==prior.get(rel): continue
                p=workspace_path(rel)
                if rel not in current: changes.append({'path':rel,'base64':None,'mode':420}); continue
                size=p.stat().st_size; total+=size
                if size>8*1024*1024 or total>16*1024*1024 or len(changes)>=2000: raise ValueError('Workspace delta exceeds transfer limit')
                changes.append({'path':rel,'base64':base64.b64encode(p.read_bytes()).decode(),'mode':current[rel]['mode']})
            result={'output':'Workspace snapshot','manifest':list(current.values()),'changes':changes if not a.get('manifestOnly') else []}
        elif tool=='apply':
            current=manifest(); expected={f['path']:f for f in a['expected']}; changes=a['changes']; prepared=[]; total=0
            if len(changes)>2000: raise ValueError('Too many workspace changes')
            for c in changes:
                p=workspace_path(c['path']); data=None if c['base64'] is None else base64.b64decode(c['base64'],validate=True)
                if c['mode'] not in (420,493): raise ValueError('Invalid file mode')
                if data is not None:
                    total+=len(data)
                    if len(data)>8*1024*1024 or total>16*1024*1024: raise ValueError('Workspace delta exceeds transfer limit')
                if current.get(c['path'])!=expected.get(c['path']): raise ValueError('Workspace changed before merge: '+c['path'])
                if p.exists() and not p.is_file(): raise ValueError('Workspace destination is not a regular file')
                prepared.append((p,data,c['mode']))
            # Validate every destination before changing anything. Keep originals for rollback on I/O failure.
            originals=[(p,p.read_bytes() if p.exists() else None,p.stat().st_mode&0o777 if p.exists() else 420) for p,_,_ in prepared]
            try:
                for p,data,mode in prepared:
                    if data is None: p.unlink(missing_ok=True)
                    else: p.parent.mkdir(parents=True,exist_ok=True); p.write_bytes(data); p.chmod(mode)
            except BaseException:
                for p,data,mode in originals:
                    if data is None: p.unlink(missing_ok=True)
                    else: p.parent.mkdir(parents=True,exist_ok=True); p.write_bytes(data); p.chmod(mode)
                raise
            result={'output':'Merged '+str(len(prepared))+' workspace changes'}
        elif tool in ('start_job','poll_job','send_job_input','stop_job','list_jobs'):
            result=job_tool(root,tool,a,r.get('job_timeout',900))
        elif tool=='bash': result=run(['/bin/bash','+h','-o','pipefail','-c',str(a['command'])])
        elif tool=='python':
            (root/'.snippet.py').write_text(str(a['code']))
            (root/'.driver.py').write_text(r['python_driver'])
            result=run([sys.executable,'-u',str(root/'.driver.py'),str(root/'.snippet.py'),str(root/'.python-state'),str(outputs)])
        elif tool=='read':
            p=path(a['path'])
            if p.stat().st_size>8*1024*1024: raise ValueError('Read exceeds 8 MiB')
            lines=p.read_text().splitlines(); start=max(0,int(a.get('offset',1))-1); end=min(len(lines),start+min(2000,max(1,int(a.get('limit',1000)))))
            shown=[]; size=0; next_line=start
            for i in range(start,end):
                line=str(i+1)+'\t'+lines[i]
                if shown and size+len(line)>32000: break
                if len(line)>32000: line=line[:32000]+' [line shortened; use a focused bash command to inspect columns]'
                shown.append(line); size+=len(line)+1; next_line=i+1
            result['output']='\n'.join(shown)
            if next_line<len(lines): result['output']+='\n[Showing lines '+str(start+1)+'-'+str(next_line)+' of '+str(len(lines))+'. Continue with read offset='+str(next_line+1)+'; use grep to find relevant code.]'
        elif tool=='write':
            p=path(a['path'],True); data=str(a['content']).encode()
            if len(data)>8*1024*1024: raise ValueError('Write exceeds 8 MiB')
            p.parent.mkdir(parents=True,exist_ok=True); p.write_bytes(data); result['output']='Wrote '+str(p.relative_to(root))
        elif tool=='edit':
            p=path(a['path'],True)
            if p.stat().st_size>8*1024*1024: raise ValueError('Edit exceeds 8 MiB')
            content=p.read_text(); old=str(a['old_string']); new=str(a['new_string']); count=content.count(old)
            if not old or count==0 or (count>1 and not a.get('replace_all')): raise ValueError('old_string must match uniquely, or use replace_all')
            p.write_text(content.replace(old,new) if a.get('replace_all') else content.replace(old,new,1)); result['output']='Edited '+str(p.relative_to(root))
        elif tool=='ls': result['output']='\n'.join(p.name+('/' if p.is_dir() else '') for p in itertools.islice(path(a.get('path','.')).iterdir(),1000))[:60000]
        elif tool=='glob':
            base=path(a.get('path','.')); pattern=str(a.get('pattern','*'))
            result['output']='\n'.join(str(path(p).relative_to(root)) for p in itertools.islice(glob.iglob(str(base/pattern),recursive=True),1000))[:60000]
        elif tool=='grep':
            regex=re.compile(str(a['pattern'])); base=path(a.get('path','.')); matches=[]; match_limit=50; pattern=str(a.get('glob') or '**/*')
            if pathlib.Path(pattern).is_absolute() or '..' in pathlib.Path(pattern).parts: raise ValueError('grep glob must stay relative to its search path')
            for p in ([base] if base.is_file() else (pathlib.Path(v) for v in glob.iglob(str(base/pattern),recursive=True))):
                if not p.is_file() or p.is_symlink() or p.stat().st_size>8*1024*1024 or any(part in ('.git','node_modules','.venv','__pycache__') for part in p.relative_to(root).parts): continue
                for i,line in enumerate(p.read_text(errors='replace').splitlines(),1):
                    if regex.search(line): matches.append(str(p.relative_to(root))+':'+str(i)+':'+line[:500])
                    if len(matches)>=match_limit: break
                if len(matches)>=match_limit: break
            result['output']='\n'.join(matches)
            if len(matches)>=match_limit: result['output']+='\n[Match limit reached; narrow the path or pattern.]'
        else: raise ValueError('Tool is unavailable in the selected executor')
    except Exception as e: result={'output':str(e)[:2000],'isError':True}
    if tool!='read' and len(str(result.get('output','')))>12000:
        text=str(result['output']); result['output']='[Output shortened from '+str(len(text))+' characters. Narrow the command or save output to a workspace file and read ranges.]\n'+text[:3000]+'\n...\n'+text[-8500:]
    files=[]; total=0
    for p in outputs.rglob('*'):
        if p.is_symlink() or not p.is_file() or not p.resolve().is_relative_to(outputs): continue
        if before.get(str(p))==p.stat().st_mtime_ns: continue
        size=p.stat().st_size
        if size>8*1024*1024 or total+size>16*1024*1024 or len(files)>=12: continue
        files.append({'name':p.name,'base64':base64.b64encode(p.read_bytes()).decode()}); total+=size
    result['files']=files
    return result

try:
    for line in sys.stdin:
        try: print(json.dumps(execute(json.loads(line))),flush=True)
        except Exception as e: print(json.dumps({'output':str(e)[:2000],'isError':True}),flush=True)
finally:
    for job in list(jobs.values()):
        job.timer.cancel(); job.stop('interrupted')
`;
