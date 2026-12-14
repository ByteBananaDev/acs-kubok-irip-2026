"""Reviewable web trial/enable/disable jobs. EL permission stays in PC config."""
import json
import threading
import time
import uuid
from pathlib import Path
from . import activation
from .config import Config
from .tools.site_config import _write, profile_key, TEST_MAX_AGE_S
from .tools.motion_test import MotionTest, Abort

PHRASES={'trial':'TEST REAL DRIVE MOTION','enable':activation.CONFIRMATION_PHRASE,'disable':'DISABLE REAL DRIVE MOTION'}


def disabled(data):
    data=json.loads(json.dumps(data))
    data.setdefault('service',{}).update(mode='read_only',real_motion_enabled=False)
    return data


def recover_trial(config_path):
    pending=Path(config_path+'.webcontrol-pending.json')
    if pending.exists():
        _write(config_path,disabled(json.loads(pending.read_text())))
        pending.unlink()


class WebMotionAdmin:
    def __init__(self,config_path,get_service,reload_service):
        self.path=config_path;self.get_service=get_service;self.reload=reload_service
        self.record_path=Path(config_path+'.webcontrol-jobs.json')
        try:self.jobs=json.loads(self.record_path.read_text())
        except (OSError,ValueError):self.jobs={}
        for job in self.jobs.values():
            if job.get('status') in ('queued','executing'):job.update(status='failed',error='service_restart_interrupted_job')
        self.lock=threading.Lock();self.job_lock=threading.Lock();self.cancel=threading.Event()

    def _save_locked(self):
        temporary=self.record_path.with_suffix('.new')
        temporary.write_text(json.dumps(self.jobs,indent=2));temporary.replace(self.record_path)

    def snapshot(self):
        with self.lock:return {'enabled':True,'jobs':list(self.jobs.values())[-10:]}

    def submit(self,payload,peer):
        action=payload.get('action');axis=payload.get('axis')
        if action not in PHRASES or axis not in ('az','el'):raise ValueError('motion_action_or_axis_invalid')
        if payload.get('confirmation')!=PHRASES[action]:raise ValueError('explicit_motion_confirmation_required')
        if not payload.get('operator_id') or payload.get('admin_confirmed') is not True:raise ValueError('admin_identity_required')
        if not 0<=time.time()-float(payload.get('issued_at') or 0)<=60:raise ValueError('admin_request_expired')
        if float(payload.get('step_up_expires_at') or 0)<time.time():raise ValueError('step_up_required')
        request_id=str(payload.get('request_id') or '')
        if not request_id or len(request_id)>128:raise ValueError('request_identity_required')
        with self.lock:
            for existing in self.jobs.values():
                if existing.get('request_id')==request_id:return {'job':dict(existing)}
            if any(j['status'] in ('queued','executing') for j in self.jobs.values()) and action!='disable':raise ValueError('motion_admin_busy')
            job={'id':uuid.uuid4().hex,'request_id':request_id,'action':action,'axis':axis,'operator_id':str(payload['operator_id']),'status':'queued','issued_at':time.time()}
            self.jobs[job['id']]=job
            if len(self.jobs)>50:self.jobs.pop(next(iter(self.jobs)))
            self._save_locked()
        if action=='disable':
            self.cancel.set()
            service=self.get_service()
            if service:
                service.arbiter.stop_all('web_motion_disabled','acs:'+job['operator_id'])
                service.arbiter.inhibit('web_motion_disabled')
                service.tx_policy.force_idle.set()
        thread=threading.Thread(target=self._run,args=(job,dict(payload),peer),daemon=True);thread.start()
        return {'job':dict(job)}

    def _selected(self,data,axis,peer,trial):
        cfg=Config.from_dict(data)
        if not cfg.axes.get(axis).enabled:raise ValueError(axis+'_disabled_in_pc_config')
        if axis=='el' and (not cfg.axes.el.motion_enabled or not cfg.motion.allow_el_motion):raise ValueError('el_blocked_on_controller')
        if cfg.real_backend and not cfg.uss.profile_validated_against_capture:raise ValueError('uss_profile_capture_validation_required')
        new=json.loads(json.dumps(data));new.setdefault('service',{}).update(mode='control',real_motion_enabled=True)
        new.setdefault('axes',{}).setdefault(axis,{})['motion_enabled']=True
        new['axes'][axis]['setpoint_limit_percent']=10 if trial else cfg.axes.get(axis).setpoint_limit_percent
        new.setdefault('uss',{}).setdefault('run_telegram_basis','operator_test')
        if new['uss']['run_telegram_basis']=='unverified':new['uss']['run_telegram_basis']='operator_test'
        new.setdefault('motion',{})['target_report_stage']='uss_acked'
        new.setdefault('clients',{}).update(motion_policy='allowlist',motion_allowlist=['127.0.0.1'] if trial else [peer,'127.0.0.1'])
        return new

    def _apply(self,data,axis=None,operator=None):
        cfg=_write(self.path,data)
        if cfg.real_backend and axis:activation.write_record(cfg,operator,[axis],activation.CONFIRMATION_PHRASE)
        elif not axis:
            Path(cfg.service.activation_file).unlink(missing_ok=True)
        self.reload()
        return cfg

    def _stop_first(self):
        service=self.get_service()
        if service is None:raise ValueError('service_restarting')
        service.arbiter.stop_all('web_activation_transition','web-admin')
        deadline=time.monotonic()+10
        while time.monotonic()<deadline:
            snap=service.broker.snapshot()
            if snap.stop_state in ('IDLE','STOP_CONFIRMED') and all(snap.axis(a).measured_speed_arcsec_s is not None and abs(snap.axis(a).measured_speed_arcsec_s)<=158 for a in ('az','el')):return
            time.sleep(.05)
        raise ValueError('stop_unconfirmed')

    def _trial(self,data,job,peer):
        axis=job['axis'];prepared=self._selected(data,axis,peer,True)
        pending=Path(self.path+'.webcontrol-pending.json');pending.write_text(json.dumps(data))
        try:
            self._apply(prepared,axis,job['operator_id']);service=self.get_service()
            if not service.wait_online(timeout=5) or not service.wait_started(timeout=5):raise ValueError('drive_not_ready')
            outer=self
            service.broker.subscribe(lambda state:outer.cancel.set() if state.last_stop_reason=='stop_request' else None)
            class Trial(MotionTest):
                def _velocity(self,percent):
                    if percent and (outer.cancel.is_set() or service.arbiter.last_stop_reason=='stop_request'):
                        raise Abort('operator_stop')
                    return super()._velocity(percent)
            report=Trial('127.0.0.1' ,service.tcp_port,axis=axis,percent=10,seconds=6,say=lambda text:None,
                              stop_reason=lambda:'operator_abort' if self.cancel.is_set() else None).run()
            report.update(profile_key=profile_key(data,axis),checked_at=time.time(),operator_id=job['operator_id'])
            record=Path(self.path+'.webcontrol-test-'+axis+'.json')
            temporary=record.with_suffix('.new');temporary.write_text(json.dumps(report,indent=2));temporary.replace(record)
            return report
        finally:
            self._apply(disabled(data));pending.unlink(missing_ok=True)

    def _enable(self,data,job,peer):
        axis=job['axis']
        path=Path(self.path+'.webcontrol-test-'+axis+'.json')
        if not path.exists():raise ValueError('successful_same_profile_trial_required')
        report=json.loads(path.read_text())
        if report.get('verdict')!='PASS' or report.get('axis')!=axis:raise ValueError('successful_same_profile_trial_required')
        if not 0<=time.time()-float(report.get('checked_at') or 0)<=TEST_MAX_AGE_S:raise ValueError('motion_trial_expired')
        if report.get('profile_key')!=profile_key(data,axis):raise ValueError('motion_profile_changed_repeat_trial')
        self._apply(self._selected(data,axis,peer,False),axis,job['operator_id'])
        return {'enabled_axis':axis,'operator_id':job['operator_id']}

    def _run(self,job,payload,peer):
        with self.job_lock:
            with self.lock:job['status']='executing'
            try:
                if job['action']!='disable':self.cancel.clear()
                if job['action']!='disable':self._stop_first()
                data=json.loads(Path(self.path).read_text())
                if job['action']=='trial':result=self._trial(data,job,peer)
                elif job['action']=='enable':result=self._enable(data,job,peer)
                else:self._apply(disabled(data));result={'motion_disabled':True}
                with self.lock:job.update(status='done',result=result,finished_at=time.time());self._save_locked()
            except Exception as exc:
                with self.lock:job.update(status='failed',error=str(exc),finished_at=time.time());self._save_locked()
