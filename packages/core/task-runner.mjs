import { consoleUpdateBusy } from './console-transaction.mjs';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, unlinkSync, openSync, closeSync, writeSync, constants, fstatSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, readPrivate, withFileLock, writeJson, processIdentity } from './atomic-fs.mjs';
import { redactSecret } from './redact.mjs';
import { validId } from './paths.mjs';

const phases = {preflight:'检查设备', download:'下载并校验', start:'启动服务', route:'检查访问入口'};
const migrationPhases = {check:'检查目录', copy:'复制文件', restore:'恢复运行状态', confirm:'确认目录'};
const terminal = new Set(['failed', 'succeeded', 'cancelled']);
export const isTerminal = status => terminal.has(status);
const taskPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const fault = (status, code, message) => Object.assign(new Error(message), {status, code});
const stamp = () => new Date().toISOString();

export class TaskRunner {
  constructor(store, execute, {canResumeUninstall=()=>false,atMigrationTarget=()=>false,validateStoreUpgrade=()=>{}} = {}) {
    this.canResumeUninstall = canResumeUninstall;
    this.atMigrationTarget = atMigrationTarget;
    this.validateStoreUpgrade = validateStoreUpgrade;
    this.session = randomUUID();
    this.store = store;
    this.execute = execute;
    this.events = new EventEmitter();
    this.events.setMaxListeners(0);
    this.pending = new Set();
    this.active = new Map();
    this.closing = false;
  }
  path(id, ext='json') {
    if (!taskPattern.test(id)) throw fault(404, 'TASK_NOT_FOUND', '找不到该任务');
    return join(this.store.paths.tasks, id + '.' + ext);
  }
  read(id) {
    const filename = this.path(id);
    if (!existsSync(filename)) throw fault(404, 'TASK_NOT_FOUND', '找不到该任务');
    return readJson(filename);
  }
  get(id) {
    const {options, targetVersion, instanceCreatedAt, ...task} = this.read(id);
    const log = this.path(id, 'log');
    task.logs = existsSync(log) ? readPrivate(log).trimEnd().split('\n').slice(-250) : [];
    return task;
  }
  list() {
    return readdirSync(this.store.paths.tasks).filter(name => name.endsWith('.json') && taskPattern.test(name.slice(0,-5)))
      .map(name => this.get(name.slice(0,-5))).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
  }
  save(task, line) {
    if (line) {
      const fd = openSync(this.path(task.id,'log'), constants.O_NOFOLLOW | constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY, 0o600);
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || (st.mode & 0o777) !== 0o600 || st.uid !== process.getuid()) throw Error('任务日志权限无效');
        writeSync(fd, stamp() + ' ' + redactSecret(String(line)).slice(0,2048) + '\n');
      } finally { closeSync(fd); }
    }
    task.updatedAt = stamp();
    writeJson(this.path(task.id), task);
    this.events.emit(task.id, this.get(task.id));
  }
  lockPath(appId) {
    if (!validId(appId)) throw fault(400,'INVALID_APP_ID','应用 ID 无效');
    return join(this.store.paths.locks, 'app-' + appId + '.json');
  }
  currentLock(appId) {
    const file = this.lockPath(appId);
    if (!existsSync(file)) return null;
    const record = readJson(file);
    // A container restart can assign PID 1 to a different daemon.
    // A process cannot have two PIDs, and each daemon creates a fresh session.
    if (record.pid === process.pid && record.session !== this.session) {
      unlinkSync(file);
      return null;
    }
    const current = processIdentity(record.pid);
    if (current && (!record.processIdentity || record.processIdentity === current)) return record;
    unlinkSync(file);
    return null;
  }
  acquire(appId, taskId) {
    if (this.closing) throw fault(503,'CLOSING','服务正在关闭');
    withFileLock(this.store.paths.locks,'reserve', () => {
      if (consoleUpdateBusy(this.store)) throw fault(409,'SELF_UPDATE_IN_PROGRESS','应用中心正在更新，请稍后再试');
      const busy = this.currentLock(appId);
      if (busy) throw Object.assign(fault(409,'APP_BUSY','应用已有操作正在进行'), {taskId:busy.taskId});
      writeJson(this.lockPath(appId),{pid:process.pid,processIdentity:processIdentity(),session:this.session,taskId});
    });
  }
  release(appId) {
    unlinkSync(this.lockPath(appId));
  }
  async exclusive(appIds, fn) {
    const acquired = [];
    try {
      for (const id of [...new Set(appIds)].sort()) { this.acquire(id, null); acquired.push(id); }
      return await fn();
    } finally {
      for (const id of acquired) this.release(id);
    }
  }
  run(operation, appId, options = {}, retryId = null) {
    const id = retryId || randomUUID();
    this.acquire(appId,id);
    const controller = new AbortController();
    let task;
    try {
      const existing = this.store.apps().find(app => app.id === appId);
      task = retryId ? this.read(id) : {
        id, appId, operation, options, createdAt:stamp(), attempts:0,
        targetVersion:options.version || (operation === 'rollback' ? existing?.previousVersions?.[0] : undefined),
        instanceCreatedAt:existing?.createdAt,
      };
      const cleanupOnly = retryId && operation==='uninstall' && !existing &&
        this.canResumeUninstall(appId,task.instanceCreatedAt);
      if (retryId && !cleanupOnly && operation !== 'install' && task.instanceCreatedAt !== existing?.createdAt)
        throw fault(409,'INSTANCE_CHANGED','原任务对应的应用实例已变更，请重新发起操作');
      if (retryId && task.status !== 'failed') throw fault(409,'TASK_NOT_FAILED','只有失败任务可以重试');
      if (operation==='upgrade' && options.fromVersion!==undefined)
        this.validateStoreUpgrade(existing,options);
      delete task.progress;
      Object.assign(task, {status:'queued', stage:null, message:'', cancellable:true, attempts:task.attempts+1,
        stages:Object.entries(operation==='migrate' ? migrationPhases : phases).map(([id,label])=>({id,label,status:'pending'}))});
      this.save(task, retryId ? '重试任务' : '任务已排队');
    } catch (error) { this.release(appId); throw error; }
    this.active.set(id,{task,controller});
    const work = new Promise(resolve => setImmediate(resolve)).then(async () => {
      const {signal} = controller;
      let progressAt = 0;
      let progressTimer;
      const flushProgress = () => {
        clearTimeout(progressTimer);
        progressTimer = undefined;
        progressAt = performance.now();
        this.save(task);
      };
      const context = { signal,
        reportProgress: progress => {
          if (signal.aborted) return;
          const previous = task.progress;
          task.progress = progress;
          const now = performance.now();
          if (progress.kind !== previous?.kind || progress.totalBytes !== previous?.totalBytes ||
              progress.receivedBytes < previous?.receivedBytes || now - progressAt >= 250) {
            flushProgress();
          } else if (!progressTimer) {
            progressTimer = setTimeout(() => {
              progressTimer = undefined;
              if (!signal.aborted && task.status === 'running') {
                try { flushProgress(); } catch { /* The next task transition still writes its durable state. */ }
              }
            }, 250 - (now - progressAt));
          }
        },
        beginCommit: () => {
          signal.throwIfAborted();
          if (task.cancellable) {
            task.cancellable = false;
            this.save(task);
          }
        },
      };
      const stage = (name, detail = '') => {
        signal.throwIfAborted();
        clearTimeout(progressTimer);
        progressTimer = undefined;
        const next = task.stages.find(item => item.id === name);
        if (!next) throw Error('未知任务阶段');
        for (const item of task.stages) if (item.status === 'running') item.status = 'succeeded';
        if (operation==='migrate') {
          for (const item of task.stages) {
            if (item===next) break;
            if (item.status==='pending') item.status='skipped';
          }
        }
        delete task.progress;
        Object.assign(next,{status:'running',detail:redactSecret(detail)});
        Object.assign(task,{stage:name,status:'running'});
        this.save(task, detail || next.label);
      };
      try {
        signal.throwIfAborted();
        await this.execute(operation,appId,options,stage,context);
        signal.throwIfAborted();
        for (const item of task.stages) if (item.status === 'running') item.status = 'succeeded';
        task.status = 'succeeded';
      } catch (error) {
        const cancelled = signal.aborted && (error === signal.reason || (error?.name === 'AbortError' && error.cause === signal.reason));
        const status = cancelled ? 'cancelled' : 'failed';
        const stopped = task.stages.find(s => s.status === 'running') || (status === 'failed' && operation==='migrate' && task.stages[0]);
        if (stopped) { stopped.status = status; task.stage = stopped.id; }
        Object.assign(task,{status,message:cancelled ? '任务已取消' : redactSecret(error?.message ?? String(error))});
      } finally {
        clearTimeout(progressTimer);
        task.cancellable = false;
        delete task.progress;
        try { this.save(task, task.status === 'succeeded' ? '任务完成' : task.message); }
        finally { this.active.delete(id); this.release(appId); }
      }
    });
    this.pending.add(work);
    work.then(() => this.pending.delete(work), () => this.pending.delete(work));
    return {taskId:id};
  }
  retry(id) {
    const task = this.read(id);
    return this.run(task.operation, task.appId, {...task.options,instanceCreatedAt:task.instanceCreatedAt,...(task.targetVersion && {version:task.targetVersion})}, id);
  }
  cancel(id) {
    const task = this.read(id);
    if (task.status === 'cancelling' || task.status === 'cancelled') return this.get(id);
    if (task.status === 'failed') {
      Object.assign(task,{status:'cancelled',cancellable:false});
      this.save(task,'任务已取消');
      return this.get(id);
    }
    const active = this.active.get(id);
    if (!active?.task.cancellable)
      throw fault(409,'TASK_NOT_CANCELLABLE','已开始切换应用或任务已完成，无法取消');
    const cancelling = {...active.task,status:'cancelling',cancellable:false,message:'正在停止并清理临时文件'};
    this.save(cancelling,cancelling.message);
    Object.assign(active.task,cancelling);
    active.controller.abort(new Error('任务已取消'));
    return this.get(id);
  }
  recover() {
    for (const {id,status,appId} of this.list()) {
      if (isTerminal(status)) continue;
      const task = this.read(id);
      withFileLock(this.store.paths.locks,'reserve', () => {
        if (this.currentLock(appId)) throw Error('另一个进程仍在执行任务');
        const app = this.store.apps().find(item => item.id === appId);
        // The installer has already rolled back every uncommitted operation.
        // A crash after its commit and before our final event is a success.
        const identityMatches = task.operation === 'install' ? app?.createdAt >= task.createdAt : app?.createdAt === task.instanceCreatedAt;
        const committed = task.operation === 'migrate' ?
          task.stage==='confirm' && identityMatches && this.atMigrationTarget(app,task.options) :
          task.stage === 'route' && (task.operation === 'uninstall' ? !app && !this.canResumeUninstall(appId,task.instanceCreatedAt) :
            identityMatches && !!task.targetVersion && app?.currentVersion === task.targetVersion);
        task.status = committed ? 'succeeded' : status === 'cancelling' ? 'cancelled' : 'failed';
        task.message = committed ? '守护进程重启后已核实操作完成' : status === 'cancelling' ? '任务已取消' :
          '守护进程重启，检查当前状态后可重试';
        task.cancellable = false;
        delete task.progress;
        for (const s of task.stages) if (s.status === 'running') s.status = task.status;
        this.save(task,task.message);
      });
    }
  }
  async close() {
    this.closing = true;
    await Promise.allSettled(this.pending);
  }
}

export function streamTask(req,res,runner,id) {
  const initial = runner.get(id);
  res.writeHead(200, {'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform',
    'X-Accel-Buffering':'no'});
  const timer = setInterval(() => res.write(': keepalive\n\n'),15000);
  const send = snapshot => {
    res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
    if (isTerminal(snapshot.status)) res.end(`event: done\ndata: ${JSON.stringify(snapshot)}\n\n`);
  };
  runner.events.on(id,send);
  res.on('close', () => { clearInterval(timer); runner.events.off(id,send); });
  send(initial);
}
