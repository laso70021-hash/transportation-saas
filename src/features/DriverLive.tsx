import { useState } from 'react'
import { Radio } from 'lucide-react'
import { useLive } from '../lib/live'
import { useApi } from '../lib/api'
import { Button } from '../components/ui/button'
export function DriverLive() {
  const api = useApi()
  const [sharing, set] = useState(false)
  const { status } = useLive('driver', sharing ? api.workspace : undefined)
  return (
    <section className="panel driver-share" data-live={status === 'Online'}>
      <Radio size={19} />
      <div>
        <b aria-live="polite">{sharing ? status || 'Connecting…' : 'Offline'}</b>
        <small>
          While online, dispatch can match you to jobs. Customers can follow assigned deliveries. Keep this
          window open.
        </small>
      </div>
      <Button
        variant={sharing ? 'outline' : 'default'}
        disabled={!api.workspace}
        onClick={() => set(!sharing)}
      >
        {sharing ? 'Go offline' : 'Go online'}
      </Button>
    </section>
  )
}
