from dataclasses import dataclass

@dataclass
class Position: az:float; el:float
class EmbeddedMover:
    def __init__(self,cfg,driver=None): self.cfg=cfg; self.driver=driver; self.target=Position(cfg.get('park_az',0),cfg.get('park_el',0)); self.actual=Position(0,0); self.moving=False
    def validate(self,az,el):
        if not self.cfg['az_min']<=az<=self.cfg['az_max']: raise ValueError('AZ outside configured limits')
        if not self.cfg['el_min']<=el<=self.cfg['el_max']: raise ValueError('EL outside configured limits')
    def move_to(self,az,el):
        self.validate(az,el); self.target=Position(float(az),float(el)); self.moving=True
        if self.driver: self.driver.move_to(az,el)
    def stop(self):
        if self.driver:self.driver.stop()
        self.moving=False
    def park(self): self.move_to(self.cfg.get('park_az',0),self.cfg.get('park_el',0))
    def telemetry(self): return {'target':self.target.__dict__,'actual':self.actual.__dict__,'moving':self.moving}
