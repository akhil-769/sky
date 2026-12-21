-- Phase 2 review: deleting an account needs a fresh device signature, so challenges
-- gain a 'delete' purpose.
ALTER TABLE challenges DROP CONSTRAINT challenges_purpose_check;
ALTER TABLE challenges ADD CONSTRAINT challenges_purpose_check
  CHECK (purpose IN ('register', 'login', 'refresh', 'recover', 'delete'));
