-- The registration a sign-in in progress made, when it needed a new one. It takes client_json's place only once that sign-in
-- succeeds: the token already held can only be refreshed by the client it was issued to.
ALTER TABLE source_connections ADD COLUMN new_client_json TEXT;
