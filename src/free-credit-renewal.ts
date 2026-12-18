import {freeTrialStore} from './free-trial-store.ts'
import {renewUsedGroupSom} from './group-som-store.ts'
import {commandPhoneHashVariants} from './whatsapp-command-access.ts'

export async function renewFreeCredits(phone:string,dependencies={
  renewSite:(hash:string)=>freeTrialStore().renewUsedCredit(hash),
  renewBot:renewUsedGroupSom,
}){
  let siteState:'renewed'|'not-found'|'not-spent'='not-found'
  for(const hash of commandPhoneHashVariants(phone)){
    const result=await dependencies.renewSite(hash)
    if(result==='renewed'){siteState=result;break}
    if(result==='not-spent')siteState=result
  }
  const botRenewed=await dependencies.renewBot(phone)
  return {siteState,siteRenewed:siteState==='renewed',botRenewed}
}
