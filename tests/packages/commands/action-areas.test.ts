import {
  ACTION_AREAS, ACTION_IDS, AGENT_ACTION_IDS, AGENT_WITHHELD_ACTION_IDS, actionArea, agentActionsInArea,
} from '@lumacast/commands';
import { describe, expect, it } from 'vitest';

describe('action areas', () => {
  it('places every action an agent can use in exactly one area', () => {
    const known = new Set(ACTION_AREAS.map((area) => area.id));
    expect(ACTION_IDS.filter((id) => !known.has(actionArea(id)))).toEqual([]);
    const listed = ACTION_AREAS.flatMap((area) => agentActionsInArea(area.id));
    expect([...listed].sort()).toEqual([...AGENT_ACTION_IDS].sort());
    expect(ACTION_AREAS.every((area) => agentActionsInArea(area.id).length > 0)).toBe(true);
  });

  it('leaves out the actions no agent is offered', () => {
    expect(agentActionsInArea('app').some((id) => AGENT_WITHHELD_ACTION_IDS.has(id))).toBe(false);
    expect(agentActionsInArea('projects')).not.toContain('project.getSnapshot');
  });
});
