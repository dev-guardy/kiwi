-- Agents are personalities, not jobs: no work is handed out, so the editor-in-chief's board is gone
-- (agents/leanings.ts). The board it kept, and each agent's own clock of the blog and the community (the
-- clocks are the blog's and the community's now: social/clock.ts), go with it.
delete from settings where key = 'orchestra.board';
delete from job_state where name like 'social.next.edp\_%';
