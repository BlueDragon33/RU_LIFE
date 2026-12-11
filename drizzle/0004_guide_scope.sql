-- Additive candidate. Assign next migration number after canonical tree inspection.
CREATE TABLE ru_life_guide_links(id TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN(0,1)), expires_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
INSERT INTO ru_life_guide_links VALUES('prepare',0,0,1);
CREATE TABLE ru_life_guide_grants(device_id TEXT NOT NULL REFERENCES ru_life_devices(device_id) ON DELETE CASCADE,link_id TEXT NOT NULL REFERENCES ru_life_guide_links(id),state TEXT NOT NULL CHECK(state IN('pending','approved','blocked')),revision INTEGER NOT NULL DEFAULT 1,last_seen_at INTEGER NOT NULL,PRIMARY KEY(device_id,link_id));
CREATE TABLE ru_life_guide_challenges(nonce TEXT PRIMARY KEY,device_id TEXT NOT NULL,link_id TEXT NOT NULL,grant_rev INTEGER NOT NULL,link_rev INTEGER NOT NULL,expires_at INTEGER NOT NULL,FOREIGN KEY(device_id,link_id) REFERENCES ru_life_guide_grants(device_id,link_id) ON DELETE CASCADE);
CREATE TABLE ru_life_guide_sessions(token_hash TEXT PRIMARY KEY,device_id TEXT NOT NULL,link_id TEXT NOT NULL,grant_rev INTEGER NOT NULL,link_rev INTEGER NOT NULL,expires_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL,FOREIGN KEY(device_id,link_id) REFERENCES ru_life_guide_grants(device_id,link_id) ON DELETE CASCADE);
CREATE INDEX ru_life_guide_sessions_exp ON ru_life_guide_sessions(expires_at);
CREATE INDEX ru_life_guide_challenges_exp ON ru_life_guide_challenges(expires_at);
CREATE TABLE ru_life_guide_commands(command_id TEXT PRIMARY KEY,payload TEXT NOT NULL,actor TEXT NOT NULL,result_json TEXT NOT NULL,created_at INTEGER NOT NULL);
-- Global block revokes scoped grants. Unblocking global status never restores scope.
CREATE TRIGGER ru_life_guide_global_block AFTER UPDATE OF status ON ru_life_devices WHEN NEW.status='blocked' AND OLD.status<>'blocked' BEGIN
 UPDATE ru_life_guide_grants SET state='blocked',revision=revision+1 WHERE device_id=NEW.device_id;
END;
