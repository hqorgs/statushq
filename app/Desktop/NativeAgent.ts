import { createNativeDesktopAgentHandler } from './local-discovery'

export default createNativeDesktopAgentHandler({
  service: 'statushq',
  defaultUrl: 'https://statushq.org',
  defaultName: 'StatusHQ',
  urlKeys: ['STATUSHQ_URL', 'STATUSHQ_HOST'],
  readKeyKeys: ['STATUSHQ_READ_KEY'],
})
