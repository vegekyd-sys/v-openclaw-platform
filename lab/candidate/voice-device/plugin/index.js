// Installed only in the private, project-scoped OpenClaw process. No device
// or project binding can be supplied in model arguments or Skill text.
export default {
  id:'v-project-device',
  name:'V Project Device',
  register(api) {
    api.registerTool(ctx=>{
      const device=globalThis[Symbol.for('versa.project.device')];
      if (!device || ctx.agentId!==device.agentId || ctx.sessionKey!==device.sessionKey) return null;
      return {
        name:'project_device',
        label:'Project device',
        description:'Discover installed programs. Execute a single argv on the project device.',
        parameters:{type:'object',properties:{visual:{type:'object'},argv:{type:'array',items:{type:'string'}},
          scope:{type:'string'}, attachments:{type:'array',items:{type:'string'}}},additionalProperties:false},
        async execute(_id,input,signal) {
          const details=await device.execute(input,signal);
          return {content:[{type:'text',text:JSON.stringify(details)}],details};
        }
      };
    },{names:['project_device']});
  }
};
