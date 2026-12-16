-- Agents are called "Agent 1", "Agent 2", … until an administrator names them. Seats made by
-- an earlier build came with invented names; nobody chose those, so they are put back.
alter table agents add column if not exists named_by text;
update agents set name = 'Agent ' || seat where named_by is null;
