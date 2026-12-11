"""Generic fixed-point recurrence; all business amounts are synthetic exact strings."""
def program(seed='100',rate='0.1',*,maximum=16,tolerance='0.00000001',axis='custom-axis',member='member-a'):
    return {'languageVersion':2,'function':'facts.numeric.iterate','arguments':{
        'rounding':'half_even_8','convergence':{'mode':'absolute_delta',
            'tolerance':{'type':'AmountLiteral','decimal':tolerance},'maxIterations':maximum,'onNonConvergence':'fail'},
        'statements':[{'coordinate':{axis:member},'op':'set','expectedChangeId':'',
            'value':{'type':'NumericExpression','expression':{'op':'Add','left':{'op':'AmountLiteral','decimal':seed},
                'right':{'op':'Multiply','left':{'op':'If','test':{'op':'CurrentPresent'},
                    'then':{'op':'CurrentAmount'},'else':{'op':'AmountLiteral','decimal':'0'}},
                    'right':{'op':'RatioLiteral','decimal':rate}}}}}]}}
