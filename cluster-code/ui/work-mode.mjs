// Work visibility belongs to the conversation, not the running job. A finished
// conversation remains discoverable until the user visits and leaves it without
// assigning another task. General-mode jobs still run independently.
export function setWorkMode(agent, enabled) {
  agent.workMode=Boolean(enabled);
  agent.reviewedCompletion=false;
}
export function enterConversation(agent) {
  if(agent?.workMode && agent.completed) agent.reviewedCompletion=true;
}
export function leaveConversation(agent) {
  if(agent?.workMode && agent.completed && agent.reviewedCompletion) setWorkMode(agent,false);
}
export function beginTask(agent) {
  agent.completed=false;agent.reviewedCompletion=false;agent.status='running';
}
export function finishTask(agent, stopped) {
  agent.completed=!stopped;agent.reviewedCompletion=false;agent.status='idle';
}
export function visibleParent(agent, agents) {
  let id=agent.parent;
  while(id){
    const parent=agents.find(a=>a.id===id);
    if(!parent)return null;
    if(parent.workMode)return parent.id;
    id=parent.parent;
  }
  return null;
}
